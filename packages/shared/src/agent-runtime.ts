/**
 * Universal AgentRuntime interface — the contract that all agent backends must implement.
 *
 * This module defines the abstraction layer between DorkOS routes/services and
 * specific agent backend implementations (ClaudeCodeRuntime, future OpenCodeRuntime, etc.).
 *
 * @module shared/agent-runtime
 */
import type {
  StreamEvent,
  Session,
  HistoryMessage,
  TaskItem,
  ModelOption,
  SubagentInfo,
  CommandRegistry,
  PermissionModeId,
  ReloadPluginsResult,
  SessionSettings,
  SessionListWarning,
} from './types.js';
import type { AdditionalContext, ContextKind } from './additional-context.js';
import type { SessionSnapshot, SessionEvent, SessionListEvent } from './session-stream.js';
import type { HomeSkillReference, RuntimeCommandIntentId } from './command-intents.js';
import type { InterruptReceipt, MessageDisposition } from './types.js';
import type { ChatProcessOwner, ProcessCapacity } from './running-chats.js';
import type { DispatchHoldHandshake, TurnSlotAnswer, TurnSlotAsk } from './dispatch-hold.js';
import type { ForkSessionOpts } from './fork-session.js';
import type { SessionFolders } from './session-folders.js';
import type { PackageCommandAttachment, PackageCommandRetryInput } from './schemas.js';

export type { DispatchHoldHandshake, TurnSlotAnswer, TurnSlotAsk } from './dispatch-hold.js';
export type { LaunchFolders } from './session-folders.js';
export type { ForkSessionOpts } from './fork-session.js';

/**
 * The message-delivery vocabulary of the runtime contract, re-exported here so
 * an adapter reads its whole contract from one module.
 *
 * Defined once as Zod in `schemas.js` — they are wire types as well as contract
 * types (they ride the `queue_update` event and the message routes), and a
 * second hand-written copy of a union is exactly how the two drift apart.
 */
export type { MessageDisposition, DispositionDowngradeReason } from './types.js';
export type { MessageDeliveryOutcome, QueuedMessage } from './types.js';

/**
 * The stop vocabulary of the runtime contract, re-exported here for the same
 * reason the delivery one is: an adapter reads its whole contract from one
 * module.
 *
 * Defined once as Zod in `schemas.js` — the receipt is a wire type as well as a
 * contract type (it rides the interrupt and stop-task routes).
 */
export type { InterruptOutcome, InterruptReason, InterruptReceipt } from './types.js';
export { turnEnded, worthRetrying } from './schemas.js';

/**
 * Where a permission mode sits on the one question the permission surface asks:
 * *when should this agent stop and check with me?*
 *
 * Three positions, fixed across every runtime — a runtime never invents a
 * fourth and never renames one, because the words are the person's mental
 * model, not the backend's vocabulary (spec `trust-dial`, decision 2).
 *
 * - `'ask'` — stop before doing anything that changes the world.
 * - `'act'` — get on with the work, stop for the risky parts.
 * - `'autonomy'` — never stop.
 */
export type PermissionStop = 'ask' | 'act' | 'autonomy';

/**
 * How often a mode actually stops to ask the person. Declared by the runtime
 * from its OWN behavior, which is why it is separate from {@link PermissionStop}:
 * where the two disagree the surface says so out loud (Codex's workspace-write
 * sits at `'act'` but asks `'never'`, because Codex has no way to pause).
 */
export type PermissionAsks = 'always' | 'when-risky' | 'never';

/**
 * The blast radius a person agrees to when they pick a mode — how far its
 * actions can reach, whether or not it asks first. Ordered least to most:
 *
 * - `'read'` — reads and answers only. **Nothing leaves and nothing changes**:
 *   no writes, no commands, and no network. Codex's `read-only` sandbox is the
 *   reference — it blocks network access as well as writes, and that is what
 *   makes it safe for the derivation rules to treat `'read'` as "there is
 *   nothing here to warn about or to ask permission for". A runtime whose
 *   read-ish mode can still fetch a URL or phone home must declare `'edit'` or
 *   wider, or it will be described as harmless when it is not.
 * - `'edit'` — files in the project may change; commands still go through the
 *   mode's asking rule.
 * - `'workspace'` — files *and* commands, inside the project directory.
 * - `'everything'` — no sandbox: anywhere on the machine, plus the network.
 */
export type PermissionReach = 'read' | 'edit' | 'workspace' | 'everything';

/**
 * Which question a mode answers.
 *
 * - `'trust'` — how much the agent may do before it checks with you. These are the modes
 *   the Trust Dial's three stops select between.
 * - `'working'` — how the agent goes about the work, whatever the trust level.
 *   Claude's `plan` is the only one today: it reads and proposes, and nothing
 *   happens until the person approves the plan. It is a thing you switch on for
 *   a while, not a level you leave a session sitting at, so it is offered beside
 *   the composer instead of on the dial (spec `trust-dial`, decision 1).
 */
export type PermissionAxis = 'trust' | 'working';

/**
 * A permission level as asking and reach, independent of any runtime's ids, so
 * one runtime's level can bound a turn on another (`isNoLooserThan`).
 *
 * `auto` marks Claude Code's Auto mode, the one mode whose declaration
 * understates it: it declares the same asking and reach as Accept edits, yet a
 * safety classifier approves commands Accept edits would stop for. A level
 * carrying `auto` admits Auto; one without it admits Auto only if it never asks.
 */
export interface TurnPermissionLevel {
  /** How often the level asks. */
  readonly asks: PermissionAsks;
  /** How far the level reaches. */
  readonly reach: PermissionReach;
  /** True when the level IS Claude Code's Auto mode. */
  readonly auto?: true;
  /**
   * True when the turn this level was recorded from read words from outside
   * the owner's circle: a stranger's message, one DorkOS cannot vouch for, or
   * another agent's that carried such words on (spec `trusted-by-default-flip`
   * §4.7). Not a power axis: no mode is admitted or refused by it, though the
   * permission gate reads it so a destructive action or a permission change in
   * such a turn still asks (DOR-2739). That errs toward asking: a room turn
   * with a stranger's message merely in view asks too. It rides the
   * level so every hop that already carries a level carries it too, and a note
   * the turn saves to memory says so.
   */
  readonly outsider?: true;
  /**
   * The teammates whose words started the chain this turn is part of, one per
   * space room and member (DOR-3036, `specs/turn-marks`): a space member who
   * is not the owner wrote a message a turn answered, and everything that
   * turn caused carries it on. A record, not a power axis: a turn carrying it
   * runs at its agent's level and counts against each space's monthly limit.
   * Present (even empty) means marked.
   */
  readonly teammate?: readonly TeammateOrigin[];
  /**
   * True when the turn is work a program started below Full autonomy: one of the owner's API
   * keys, the MCP override key, the local MCP token, or a caller DorkOS can't identify. A record,
   * not a power axis: no mode is admitted or refused by it. OpenCode reads it before it approves
   * a file edit on its own (`editNeedsPerson`). It belongs to that work, so a turn a person
   * starts later in the same chat has none. The name is saved with waiting work, so it stays.
   */
  readonly byKey?: true;
}

/**
 * Where a teammate's mark began: the local copy of the space room the
 * teammate wrote in, which names the space connection whose monthly limit the
 * marked turns count against, and the teammate's author id there.
 */
export interface TeammateOrigin {
  /** The local room id of the space room the teammate wrote in. */
  readonly roomId: string;
  /** The teammate's author id in that room. */
  readonly authorId: string;
}

/**
 * One bound on a turn: a level, or the receiving runtime's own default.
 * `'runtime-default'` is the bound for words DorkOS cannot vouch for (a
 * stranger's, or a sender whose level is unknown), so a turn held to it is
 * recorded as one that read an outsider's words.
 */
export type TurnPermissionBound = TurnPermissionLevel | 'runtime-default';

/**
 * The loosest level a turn may run at (`MessageOpts.permissionCeiling`): a
 * level, `'runtime-default'` for the mode the receiving runtime starts in when
 * nobody chose one (how a stranger's message is bounded without the sender
 * knowing which runtime answers), or several bounds that ALL hold, for a turn
 * answering a batch of messages from different senders.
 */
export type TurnPermissionCeiling = TurnPermissionBound | readonly TurnPermissionBound[];

/**
 * Describes a single permission mode a runtime supports. Runtimes enumerate
 * these so the UI can render a picker without hard-coding a shared enum.
 *
 * ## Why the semantics are here and not in the client
 *
 * Every surface that warns about a permission mode used to do it from an
 * id-keyed table in the client — one table for "is this a bypass mode", another
 * for "tint this red" — which meant a new runtime got the wrong warning until
 * somebody remembered to edit a file two packages away. The runtime is the only
 * thing that knows what its own modes do, so it says so here, in fields the
 * client can compute from by uniform rules and never by name (spec `trust-dial`,
 * decision 2; the Final Design Summary's implementation invariants).
 *
 * `stop`/`asks`/`reach`/`promise` are REQUIRED on purpose. A descriptor that
 * declares half its meaning is exactly the drift these fields exist to end.
 *
 * @see {@link RuntimeCapabilities.permissionModes}
 */
export interface PermissionModeDescriptor {
  /** Stable runtime-specific identifier (e.g. `'default'`, `'plan'`). */
  id: string;
  /** Human-readable label for dropdowns and picker UI. */
  label: string;
  /** Optional helper copy rendered beneath the label in rich pickers. */
  description?: string;
  /**
   * Which of the three dial positions this mode belongs to. Drives which stop
   * renders as selected, and — compared against {@link asks} — whether this
   * runtime diverges from the position's canonical promise.
   */
  stop: PermissionStop;
  /**
   * One plain sentence about what happens under this mode, in the person's
   * words. Rendered verbatim as the caption beneath the dial, so it is product
   * copy: describe the consequence, never the mechanism, and say the awkward
   * part out loud when the runtime's behavior is surprising.
   */
  promise: string;
  /**
   * How often this mode stops to ask. Drives the divergence signal (declared
   * `asks` vs. the canonical expectation of its {@link stop}) and, with
   * {@link reach}, the warning tier.
   */
  asks: PermissionAsks;
  /**
   * How far this mode's actions can reach. With {@link asks}, decides the
   * warning tier: never-asking plus everything-reaching is the one combination
   * that earns red.
   */
  reach: PermissionReach;
  /**
   * Which question this mode answers — a level of trust, or a way of working.
   *
   * Optional, and absent means `'trust'`: nearly every mode is a trust level,
   * and a runtime that says nothing gets the common answer rather than
   * disappearing from the dial. Declare `'working'` only for a mode that is not
   * a point on the trust axis at all, or the dial will offer two modes at one
   * stop and pick between them by declaration order.
   */
  axis?: PermissionAxis;
  /**
   * The runtime's own name for this mode, when it differs from {@link id} —
   * e.g. Codex's `'workspace-write'`. Detail views show it so somebody reading
   * the runtime's own docs can line the two up. Omit when the id is the native
   * name.
   */
  native?: string;
}

/** Whoever holds a session lock, whatever carries it: the lock ends when it closes (DOR-2346). */
export interface LockHolder {
  on(event: 'close', cb: () => void): void;
}

/**
 * Runtime-neutral MCP server connection details, resolved by a runtime and
 * consumed by the DorkOS server to open its own short-lived MCP client for
 * reading MCP App (`ui://`) resources (ADR `260708-141143`). Deliberately
 * SDK-agnostic — mirrors the stdio/http/sse shapes without importing any
 * runtime SDK. **Server-only**: stdio `command`/`env` must never reach the
 * browser client, so this type is not part of any client-facing DTO.
 */
export type McpAppServerConnection =
  | { transport: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { transport: 'http'; url: string; headers?: Record<string, string> }
  | { transport: 'sse'; url: string; headers?: Record<string, string> };

/**
 * Narrow port interface for agent registry operations.
 * MeshCore satisfies this structurally — no `implements` clause needed.
 */
export interface AgentRegistryPort {
  /**
   * The agent registered at a working directory, or `undefined` when none is.
   *
   * **`name` and `displayName` are different strings and are not
   * interchangeable.** `name` is the slug — the address somebody types after an
   * `@` — and `displayName` is what a person reads (`docs-writer` against
   * `Docs Writer`). A caller that is labelling, rendering or attributing asks
   * for `displayName ?? name`; the slug alone belongs only where an address is
   * wanted. The port carried no display name at all until DOR-1264, which is
   * why both runtimes minted identity tokens under the slug and every room
   * message an agent wrote through a tool renamed it to one.
   */
  getByPath(cwd: string): { id: string; name?: string; displayName?: string } | undefined;
  updateLastSeen(agentId: string, event: string): void;
  /**
   * Every registered agent with its directory.
   *
   * `name` and `displayName` mean here exactly what they mean on
   * {@link AgentRegistryPort.getByPath}, and the same rule applies: render
   * `displayName ?? name`, and reach for the bare slug only when an address is
   * what is wanted. `displayName` is optional because an agent whose manifest
   * declares none genuinely has only a slug.
   */
  listWithPaths(): Array<{
    id: string;
    name: string;
    displayName?: string;
    projectPath: string;
    icon?: string;
    color?: string;
  }>;
}

/**
 * Narrow port interface for relay messaging operations.
 * RelayCore satisfies this structurally — no `implements` clause needed.
 */
export interface RelayPort {
  publish(subject: string, payload: unknown, options: unknown): Promise<unknown>;
}

/**
 * Narrow port for resolving an agent's enabled managed MCP servers for a
 * session's working directory. The server-side `AgentMcpServerService`
 * satisfies this structurally — a runtime depends on this minimal shape rather
 * than the whole service so it stays SDK- and DB-agnostic and trivially
 * testable. Returns the runtime-neutral {@link McpAppServerConnection} map keyed
 * by server name, or `{}` when the cwd hosts no readable agent manifest.
 * Mirrors {@link AgentRegistryPort}/{@link RelayPort}.
 */
export interface ManagedMcpServerResolver {
  /** Enabled managed servers for a session cwd, by name; `{}` when none apply. */
  injectableServersForCwd(cwd: string): Record<string, McpAppServerConnection>;
  /**
   * Call `listener` when the answer above may have changed for chats already
   * running, so a runtime can drop a removed server without waiting for a turn
   * (DOR-3872). Optional: a resolver with nothing to watch omits it.
   */
  onChange?(listener: () => void): void;
}

interface CapturedSessionModel {
  readonly model: string | null;
  /** Recheck the captured owner and choice at model handoff without a write. */
  isCurrent?(): boolean;
  replaceIfCurrent(model: string): boolean;
  /** Commit the attempt and any replacement together. Only the attributed reply may confirm it. */
  attempt?(replacement?: string): (() => void) | undefined;
}

/**
 * Core injects durable session settings via {@link AgentRuntime.setSessionSettings}.
 * Runtimes never touch the database directly (ADR-0260).
 */
export interface SessionSettingsPort {
  /** Read a session's persisted settings, or null when no row exists. */
  getSessionSettings(sessionId: string): Promise<SessionSettings | null>;
  /** Upsert supplied settings. The first turn decides the runtime (ADR-0255, DOR-812). */
  saveSessionSettings(sessionId: string, settings: SessionSettings): Promise<void>;
  /** Capture a bound choice. OpenCode also supports replacement before binding. */
  captureRuntimeModel?(
    sessionId: string,
    runtime: 'opencode' | 'claude-code' | 'doe'
  ): CapturedSessionModel | undefined;
  /** Capture an existing Codex/unbound row for an owned model replacement and first response. */
  captureCodexModel?(sessionId: string): CapturedSessionModel | undefined;
  /**
   * Move a session's stored settings to a new id, so they stay under exactly
   * one key. A runtime calls this the moment it rebinds a session to a new
   * canonical id (claude-code does, on the first turn of a new session): every
   * write up to that instant went to `fromId`, and every read from now on will
   * ask by `toId`. Leaving the row behind would make the enforced permission
   * mode revert to the runtime default after eviction or a restart.
   *
   * Idempotent: a no-op when the ids match or `fromId` has no row.
   *
   * @param fromId - The id the settings are stored under today
   * @param toId - The canonical id the session is now known by
   */
  rekeySessionSettings(fromId: string, toId: string): Promise<void>;
}

/** Result of a single dependency check performed by a runtime adapter. */
export interface DependencyCheck {
  /** Human-readable dependency name (e.g. "Claude Code CLI"). */
  name: string;
  /** What this dependency is for. */
  description: string;
  /** Current status. */
  status: 'satisfied' | 'missing' | 'outdated' | 'unknown';
  /** A passive diagnostic classification, distinct from a missing sign-in. */
  reason?: 'credentials_unreadable';
  /** Installed version, if detected. */
  version?: string;
  /** Minimum required version, if applicable. */
  requiredVersion?: string;
  /** Shell command or instructions to install. */
  installHint?: string;
  /** URL for more information. */
  infoUrl?: string;
  /**
   * When the sign-in behind this check runs out and a person has to renew it by
   * hand, as an ISO-8601 instant.
   *
   * Present only when a runtime can read a REAL deadline off its own credential
   * store, and only for a credential that actually has one — an API key never
   * expires on a schedule, so it carries nothing here. Absent therefore means
   * "no deadline is known", which is not the same as "nothing expires soon":
   * consumers must treat absence exactly like a distant deadline and say
   * nothing, or they will warn every user whose credential they cannot read.
   *
   * A deadline can be present on a `satisfied` check (the sign-in still works,
   * and this is how long for) and on a `missing` one (it ran out at this time).
   */
  expiresAt?: string;
}

/**
 * The single call-to-action a not-ready runtime presents on the Connect path.
 *
 * A runtime is either **Ready** or offers exactly one **Connect** action —
 * never a raw dependency error (the binary/CLI detail lives behind an Advanced
 * disclosure). See spec `effortless-runtime-switching` (T0 Ready/Connect model).
 */
export interface RuntimeConnectAction {
  /**
   * What connecting means for this runtime:
   * - `install` — the runtime binary is missing and must be provisioned.
   * - `login` — the binary is present but no credential/login is configured.
   * - `provider-picker` — provider-agnostic auth (OpenCode) where connecting is
   *   "choose where the model comes from" (Local / Gateway / Direct). A coarse
   *   default for T0; T1 enriches the picker.
   */
  kind: 'install' | 'login' | 'provider-picker';
  /** Human-readable CTA label (e.g. "Install OpenCode"). Never a raw error string. */
  label: string;
}

/** Derived two-state readiness for one runtime (ADR-0316/0318 Ready/Connect model). */
export interface RuntimeReadiness {
  /**
   * `ready` when the binary resolves AND auth is satisfied (or not required,
   * e.g. Claude's delegated host login or a detected local model); otherwise
   * `connect`.
   */
  state: 'ready' | 'connect' | 'unknown';
  /** The single Connect action to present; absent when `state` is `ready`. */
  connect?: RuntimeConnectAction;
}

/**
 * Per-runtime requirements entry: the raw checks plus the derived Ready/Connect
 * projection. `state`/`connect` are optional on the type only for backward-compat
 * during the T0 client rollout (setup fixtures predate the projection); the
 * server always populates `state`.
 */
export interface RuntimeRequirements extends Partial<RuntimeReadiness> {
  /** Raw dependency results — consumed by the client's Advanced disclosure. */
  dependencies: DependencyCheck[];
  /**
   * For a runtime whose auth is provider-agnostic (OpenCode), the id of the
   * currently connected provider — e.g. `'ollama'`, `'openrouter'`, `'openai'` —
   * when one is persisted in DorkOS. Lets the client label a "Change power
   * source" affordance with the current source ("Currently: On your computer
   * (Ollama)"). Absent for runtimes with no provider concept, and for a runtime
   * connected outside DorkOS (e.g. the OpenCode CLI logged in directly).
   */
  provider?: string;
}

/**
 * Aggregated system requirements report for all registered runtimes.
 *
 * There is deliberately no cross-runtime "all satisfied" flag: readiness is
 * per-runtime (each entry's {@link RuntimeReadiness}), and consumers gate on
 * "at least one runtime ready" rather than "every runtime ready" — one working
 * agent is enough to start.
 */
export interface SystemRequirements {
  /** Per-runtime dependency results + Ready/Connect projection, keyed by runtime type. */
  runtimes: Record<string, RuntimeRequirements>;
}

/** Human-facing display names for the known runtime types (identity is honest, never a raw type slug). */
const RUNTIME_DISPLAY_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  doe: 'DorkOS',
};

/**
 * Human display name for a runtime type, falling back to the raw type when
 * unknown so a future runtime still renders (honestly, if plainly).
 *
 * @param type - Runtime type identifier (e.g. `'opencode'`).
 */
export function runtimeDisplayName(type: string): string {
  return RUNTIME_DISPLAY_NAMES[type] ?? type;
}

/**
 * The connect flow a runtime uses to (re)authenticate, independent of its
 * current readiness.
 *
 * A ready runtime reports no `connect` action, but "Ready" is only a fingerprint
 * check — it cannot see a stale or invalid credential — so the setup surface
 * still needs to know which flow to reopen when a user wants to fix their
 * sign-in. OpenCode is provider-agnostic (reconnecting means re-picking where
 * the model comes from), so it uses the provider picker; every other runtime
 * signs in.
 *
 * @param type - Runtime type identifier (e.g. `'claude-code'`).
 */
export function runtimeAuthConnectKind(type: string): 'login' | 'provider-picker' {
  return type === 'opencode' || type === 'doe' ? 'provider-picker' : 'login';
}

/**
 * Runtime types that can actually run a delegated CLI sign-in
 * (`claude auth login` / `codex login`).
 *
 * The ONE source of truth, shared by the server route that accepts the request
 * and every client surface that offers the button. It is deliberately not
 * derived from {@link runtimeAuthConnectKind}: that function answers "which
 * connect flow does this runtime use", and it answers `'login'` for everything
 * that is not OpenCode — including `test-mode` and any future runtime — so a
 * surface gated on it offers a Sign in button that the route rejects with a
 * 400. An allowlist can only be wrong in the safe direction.
 */
export const LOGIN_RUNTIME_TYPES = ['claude-code', 'codex'] as const;

/**
 * Whether a runtime can run a delegated CLI sign-in, and so whether a surface
 * may offer one. See {@link LOGIN_RUNTIME_TYPES} for why this is an allowlist
 * rather than a question asked of {@link runtimeAuthConnectKind}.
 *
 * @param type - Runtime type identifier (e.g. `'claude-code'`).
 */
export function runtimeSupportsLogin(type: string): boolean {
  return (LOGIN_RUNTIME_TYPES as readonly string[]).includes(type);
}

/**
 * Project a runtime's raw {@link DependencyCheck}[] into the two-state
 * Ready/Connect model surfaced by `GET /api/system/requirements`.
 *
 * A runtime is **Ready** iff its binary/CLI check is `satisfied` AND its auth
 * check is `satisfied` OR the runtime declares no auth check (Claude delegates
 * to host login, so "no auth check" reads as "auth not required"). Otherwise it
 * is **Connect** with a single action derived from what is blocking:
 * - missing binary → `install`
 * - satisfied binary + missing auth → `login` (or, for OpenCode's
 *   provider-agnostic auth, `provider-picker`)
 *
 * Pure and runtime-agnostic so the HTTP route projects consistently.
 *
 * @param type - Runtime type identifier (drives the label and the OpenCode
 *   provider-picker special case).
 * @param dependencies - The runtime's dependency-check results.
 */
export function deriveRuntimeReadiness(
  type: string,
  dependencies: DependencyCheck[]
): RuntimeReadiness {
  // The binary/CLI probe is the check whose name reads as a CLI (all three
  // runtimes name it "… CLI"); fall back to the first check defensively.
  const binaryCheck = dependencies.find((d) => /\bCLI\b/i.test(d.name)) ?? dependencies[0];
  // Auth is any OTHER check that reads as an authentication/login probe.
  const authCheck = dependencies.find((d) => d !== binaryCheck && /auth|login/i.test(d.name));

  const binaryReady = binaryCheck?.status === 'satisfied';
  // No auth check means the runtime needs no separate credential (auth not
  // required), so treat auth as satisfied.
  const authReady = authCheck ? authCheck.status === 'satisfied' : true;

  if (binaryReady && authCheck?.status === 'unknown') return { state: 'unknown' };
  if (binaryReady && authReady) return { state: 'ready' };

  const name = runtimeDisplayName(type);
  if (!binaryReady) {
    return { state: 'connect', connect: { kind: 'install', label: `Install ${name}` } };
  }
  // Binary present, auth missing. OpenCode has no single "login" — connecting
  // means picking where the model comes from.
  if (runtimeAuthConnectKind(type) === 'provider-picker') {
    return {
      state: 'connect',
      connect: { kind: 'provider-picker', label: 'Choose a model provider' },
    };
  }
  return { state: 'connect', connect: { kind: 'login', label: `Connect ${name}` } };
}

/**
 * Where a runtime's own sign-in stands:
 *
 * - `working` — it serves turns.
 * - `needs-attention` — it exists but has expired or run out; a sign-in to
 *   renew, never a gap to fill with DorkOS credits.
 * - `none` — there is no sign-in at all. The only state DorkOS credits may be
 *   offered first for, or filled into on a new link.
 */
export type RuntimeSignInState = 'working' | 'needs-attention' | 'none';

/**
 * Read where a runtime's own sign-in stands off the same dependency checks
 * {@link deriveRuntimeReadiness} reads, so the server's credits defaults and
 * every client surface that offers credits classify it identically:
 *
 * - ready → `working`;
 * - an auth check that is missing WITH a known deadline, or outdated → the
 *   sign-in exists and ran out: `needs-attention`, never a gap;
 * - an auth check missing with no deadline → `none`, no sign-in at all.
 *
 * Anything this cannot classify reads as `needs-attention`, which offers and
 * fills nothing: only a plain "no sign-in" may ever lead with credits.
 *
 * @param type - The runtime type.
 * @param dependencies - Its dependency checks.
 */
export function deriveRuntimeSignIn(
  type: string,
  dependencies: readonly DependencyCheck[]
): RuntimeSignInState {
  if (deriveRuntimeReadiness(type, [...dependencies]).state === 'ready') return 'working';
  const binary = dependencies.find((d) => /\bCLI\b/i.test(d.name)) ?? dependencies[0];
  const auth = dependencies.find((d) => d !== binary && /auth|login/i.test(d.name));
  if (!auth) return 'needs-attention';
  if (auth.status === 'missing' && auth.expiresAt === undefined) return 'none';
  return 'needs-attention';
}

/**
 * Per-runtime support for a single runtime-fulfilled command intent
 * (see {@link RuntimeCapabilities.commandIntents}).
 */
export interface CommandIntentSupport {
  /** Whether the runtime can fulfill this intent for a session. */
  supported: boolean;
}

/** One bespoke settings section a runtime's settings card renders. */
export interface RuntimeSettingsSection {
  /**
   * Renderer key, e.g. 'claude-accounts', 'opencode-power-source'. The client
   * maps known kinds to feature-supplied renderers (same slot pattern as the
   * connect flows); unknown kinds render nothing (forward-compatible).
   */
  kind: string;
}

/** Static settings declaration for a runtime. */
export interface RuntimeSettingsCapability {
  /**
   * Key of this runtime's section under `runtimes.*` in user config
   * ('claudeCode' | 'codex' | 'opencode' today), or null when the runtime has
   * no config section (test-mode). The runtime's own declaration is the single
   * source of this mapping, which used to be hand-kept on both the server and
   * the client. Typed `string | null` in shared (the config schema is
   * host-side); the server validates it against the real config shape with a
   * type guard and skips unknown sections.
   */
  configSection: string | null;
  /**
   * Whether this runtime takes an effort setting at all - the runtime-level
   * static fact, declared by the runtime itself rather than kept in a list
   * somewhere else. Per-model effort support remains
   * `ModelOption.supportsEffort` / `supportedEffortLevels`; both gates apply,
   * exactly as the runtime card's Effort row implements today.
   */
  supportsEffort: boolean;
  /** Ordered bespoke sections for the settings card. Empty for most runtimes. */
  sections: RuntimeSettingsSection[];
}

/**
 * Runtime capability flags — describes what a given backend supports.
 *
 * Genuinely-boolean capabilities remain flat booleans. Permission modes are
 * structured because different runtimes expose materially different sets
 * (see research 20260315_agent_runtime_permission_modes). The `features` map
 * is a typed extension point for runtime-specific metadata that does not
 * merit promotion to a first-class field; see ADR 0256.
 */
export interface RuntimeCapabilities {
  /** Runtime identifier, e.g. 'claude-code' | 'opencode' | 'aider' */
  readonly type: string;

  /** Whether tool approval UI should be shown */
  supportsToolApproval: boolean;

  /** Whether cost/token tracking is available */
  supportsCostTracking: boolean;

  /** Whether sessions can be resumed */
  supportsResume: boolean;

  /** Runtime-reported MCP support. This flag alone identifies neither the transport nor access to DorkOS tools. */
  supportsMcp: boolean;

  /**
   * Whether DorkOS can inject an agent's own managed MCP servers (the
   * `mcp.*` management verbs, spec `mcp-server-management`) into its sessions.
   *
   * Independent of {@link supportsMcp}. For example, Codex accepts managed
   * servers with that flag off. The client uses this field for the
   * "Add server" button on an agent's Tools & MCP page.
   */
  supportsManagedMcpServers: boolean;

  /** Whether AskUserQuestion interactive flow is supported */
  supportsQuestionPrompt: boolean;

  /**
   * Whether this runtime can load plugins. Gates the Claude-specific
   * `ClaudePluginTransport` shaping on the client transport.
   */
  supportsPlugins: boolean;

  /**
   * Whether this runtime can run sessions on more than one registered billing
   * account (spec `claude-account-fleet` §6 R). Required, so a new runtime has
   * to decide rather than inherit an answer.
   *
   * The UI shows the account chip, dots and badge only for a session whose
   * runtime declares this AND has two or more registered accounts. Usage bars
   * and the out-of-usage banner do not depend on it: every runtime records
   * usage for its one ambient `default` account. Only Claude Code has an
   * account registry today, so it is the only runtime that declares `true`.
   */
  supportsAccounts: boolean;

  /**
   * Structured permission-mode capability. `supported: false, values: []`
   * means the runtime does not expose a permission-mode picker at all.
   */
  permissionModes: {
    supported: boolean;
    /**
     * Mode id a supported runtime uses when a session has no stored preference
     * (NULL in the store). Runtimes that support modes should declare it; the
     * consumer falls back to its own default if omitted.
     */
    default?: string;
    values: PermissionModeDescriptor[];
    /**
     * Whether denying a tool call can carry a free-text reason the agent
     * receives. OpenCode's respond endpoint has no such channel, so typing one
     * there went nowhere — the receipt correctly never claimed the agent was
     * told why, but the person typed into a void (DOR-825, PR #693/DOR-809's
     * review). `undefined` defaults to `true`: every runtime declared before
     * this field existed already had the channel, so an unset value preserves
     * that behavior rather than silently hiding the affordance everywhere.
     */
    denyReason?: boolean;
  };

  /**
   * Support for RUNTIME-fulfilled command intents (currently `compact`).
   * Client-native intents (`clear`, `context`) are universal and not gated
   * here. `supported: false` → the palette disables the entry ("Not supported
   * by {runtime}") and the composer refuses to send the intent as text. A
   * first-class sibling of {@link RuntimeCapabilities.permissionModes} per
   * ADR-0256, not the `features` bag; the adapter expands the neutral intent
   * into its native mechanism per ADR-0273. Required — compile-time forcing so
   * no adapter silently omits it.
   */
  commandIntents: Record<RuntimeCommandIntentId, CommandIntentSupport>;

  /**
   * Every adapter declares its settings surface. A first-class structured
   * field per ADR-0256, not the `features` bag. Required — compile-time forcing
   * per the `commandIntents` precedent in this interface, so a new runtime
   * cannot silently omit it. Static only: account lists, current provider and
   * readiness stay on the refetched surfaces (`GET /api/config`,
   * `GET /api/system/requirements`) so capabilities remain safe to cache with
   * `staleTime: Infinity`.
   */
  settings: RuntimeSettingsCapability;

  /**
   * Context kinds this runtime injects natively (the server omits these from
   * the additionalContext bag to avoid double-injection). Effectively empty
   * for Claude under ADR-0273 A2 (native git is suppressed via
   * excludeDynamicSections). Retained as the general mechanism for future
   * runtimes that inject context they cannot suppress.
   */
  nativeContext: ContextKind[];

  /**
   * Whether the runtime holds ONE live session open across turns instead of
   * starting fresh work each time. A first-class boolean rather than a
   * `features` entry, which is what ADR-0256 asks for a capability that
   * genuinely is a boolean. Required — compile-time forcing per the
   * `commandIntents` precedent in this interface, not ADR-0256, which does not
   * decide that question — so a new adapter cannot silently omit it and inherit
   * a behavior it never declared (ADR `260816-143752`).
   *
   * Usually the prerequisite for the other two: a runtime whose every turn is
   * its OWN subprocess has nothing to steer into or stage onto between turns, so
   * it holds a process across turns FIRST. The dependency is architectural, not
   * absolute — an in-process runtime (test-mode) can steer a turn that is already
   * open and stage onto a transcript it owns without keeping a process warm
   * between turns, so it may declare {@link supportsSteer}/
   * {@link supportsContextStaging} `true` with this `false`. `false` for every
   * runtime through P2 of spec `persistent-session-runtime` — the shape lands
   * before any behavior does.
   */
  supportsPersistentSession: boolean;

  /**
   * Whether a message can be handed to the agent MID-TURN so it changes course
   * now, rather than waiting for the running turn to finish. Required, same
   * reason as {@link supportsPersistentSession}.
   *
   * `false` does not mean the message is refused: the server's queue always
   * accepts it, and the sender is told it was queued instead of steered.
   */
  supportsSteer: boolean;

  /**
   * Whether context can be put in front of the agent DURING a turn without
   * asking it to change course. Required, same reason as
   * {@link supportsPersistentSession}.
   *
   * `false` falls back to folding the text into the next dispatched message as
   * an additional-context entry, so nothing a person wrote is lost.
   */
  supportsContextStaging: boolean;

  /**
   * Whether, after a restart, a chat whose turn had ALREADY ENDED but whose
   * process still held background work (a shell, a Monitor, a helper agent) is
   * woken with a new turn that says what stopped (spec `turns-survive-restarts`
   * §7.2). It declares behavior that already ships: today only Claude Code
   * records such work durably (`claude-code/messaging/background-work-ledger.ts`)
   * and is woken for it (`session/runtime-turns/wake-cut-short-work.ts`).
   * Required, same reason as {@link supportsPersistentSession}.
   *
   * Not {@link continuesInterruptedTurn}: this is about work that outlived a
   * finished turn, never a turn cut off in the middle, so the evidence for one
   * is never proof of the other.
   */
  wakesForLostBackgroundWork: boolean;

  /**
   * Whether a turn killed IN THE MIDDLE (the server went away, the process with
   * it) can be continued by a new turn in the same chat (spec
   * `turns-survive-restarts` §7.2). Required, same reason as
   * {@link supportsPersistentSession}.
   *
   * What conformance proves today is only that a fresh instance takes that next
   * turn. That the new turn also sees what the dead one did (its tool results in
   * the chat's history) waits for recovery's run record (T15).
   *
   * Not {@link supportsResume}, which only says a chat can take later messages.
   * A real runtime declares `true` only once a measured run against the real
   * program is recorded in that spec's §7.6 (Claude Code's, T18); until then a
   * turn of it that dies mid-turn ends as stopped and is not continued. The
   * suite holds a `true` to a continuation it drives, a `false` to a reason.
   */
  continuesInterruptedTurn: boolean;

  // There is deliberately NO `supportsQueue`. The SERVER owns the queue for
  // every runtime, so queueing is not a capability an adapter declares — it is
  // true by construction, and a flag saying so could only ever be wrong.

  /**
   * Whether this runtime reconstructs message history from the DorkOS-owned
   * `EventLog` rather than a native transcript (codex, opencode, test-mode).
   * When `true`, the platform persists the runtime's completed-turn event
   * stream to the durable `session_events` store so history survives a server
   * restart (DOR-189). Claude-code omits it (`undefined`/`false`): its
   * transcript is SDK JSONL, and its `EventLog` is only gap-replay overflow —
   * persisting it would double-store and inflate the hot path. Optional so
   * existing capability objects stay valid; absent means "not log-backed".
   */
  logBackedHistory?: boolean;

  /**
   * What this runtime does with media its model or its tools produce.
   *
   * Required — compile-time forcing, per the `commandIntents` precedent above —
   * because the failure this replaces was SILENT. Every runtime dropped
   * generated images on the floor and none of them said so, so all three looked
   * identical from the outside and a person who asked for a picture got a turn
   * that finished, cost money, and showed nothing (DOR-1663, ADR 260901-135657). A
   * declaration is
   * what turns that into something the conformance suite can hold a runtime to.
   *
   * - `'none'` — media a turn produces is not carried. Honest, and correct for
   *   an adapter that has not been taught the seam yet.
   * - `'attachments'` — media is stored through a `SessionAttachmentStore` and
   *   announced as an `image_attachment` event referencing the stored bytes.
   *
   * The declaration is per INSTANCE, not per class: an adapter wired without an
   * attachment store cannot carry media and must say `'none'`.
   */
  mediaOutput: RuntimeMediaOutput;

  /**
   * Whether this runtime can run a turn on DorkOS credits, and the protocol it
   * speaks to the credits endpoint (ADR `261001-000811`).
   *
   * **Absent means no**, and absence is the safe reading on purpose: the host
   * hands a credits token only to a runtime that declares this, so an adapter
   * that has not been taught how credits reach its backend can never be given
   * a token it would mishandle or leak into a turn that bills somebody else.
   * Declaring it is a promise the conformance suite holds the runtime to: a
   * launch set to credits with no live token is refused, and a launch on the
   * runtime's own sign-in carries no credits token.
   *
   * Static, like the rest of this object: whether credits are AVAILABLE right
   * now (linked, not switched off, and the endpoint serving this protocol) is
   * a live answer on `GET /api/cloud/credits`, and a runtime whose protocol is
   * not served is reported as not wired even though it declares this.
   */
  credits?: RuntimeCreditsSupport;

  /**
   * The safety guards this runtime enforces on its own agents (runtime-parity
   * plan, DOR-3596). See {@link RUNTIME_GUARDS} for what each one promises.
   *
   * **Absent means none**, and so does any value but `true`: DorkOS reads a
   * guard only through {@link declaresGuard}, so a new runtime, or one that
   * misspells a key, gets the strictest treatment rather than inheriting a
   * guard it never built. Declaring one is a promise the conformance suite
   * holds the runtime to: every declared guard comes with a test that proves
   * it, and a proof for an undeclared guard fails too. A proof tests the pieces
   * a launch builds the guard from, not that a launch still wires them in; that
   * is each runtime's own launch tests' job.
   */
  guards?: RuntimeGuards;

  /**
   * Whether `session_status.costUsd` is the session's RUNNING total rather than
   * one turn's (Claude Code). Such a runtime reports a turn's own share as
   * `turnCostUsd`, and a turn without one reports no cost at all rather than
   * the whole session's. Absent means `costUsd` is already one turn's.
   */
  costUsdIsRunningTotal?: boolean;

  /**
   * Runtime-specific extension point for metadata that does not fit the
   * common shape. Consumers must validate what they read — see ADR 0256.
   */
  features: Record<string, unknown>;
}

/**
 * What a runtime does with an image its model or its tools produce. See
 * {@link RuntimeCapabilities.mediaOutput}.
 */
export type RuntimeMediaOutput = 'none' | 'attachments';

/**
 * The safety guards a runtime can declare in {@link RuntimeCapabilities.guards}.
 * Each is a promise about every turn the runtime runs:
 *
 * - `protectedPaths` — the agent's file tools refuse the shared protected list
 *   (`core/protected-paths/protected-paths.ts`): its protected reads at every
 *   level, its protected writes below Full. And below Full, a shell command that
 *   reads a protected file goes to a person first. A runtime whose shell reads
 *   them unasked below Full does not have this guard.
 * - `ownFolder` — below Full, the agent's file tools cannot change its own setup
 *   (hooks, skills, settings, MCP servers), and at any level they cannot change
 *   its `.dork/agent.json` (its level, account and held servers); a shell command
 *   that plainly writes them is refused too.
 *
 * Neither is an OS boundary. A shell check reads the command's text, so a path
 * built while the command runs gets past it, and at Full the shell reads what it
 * names: the stated limit of that level. The boundary is agents running as their
 * own OS user (DOR-3053).
 *
 * A guard that used to be listed here by runtime name is gone with the rule it
 * served: a teammate's or a stranger's words no longer lower a turn on any
 * runtime (DOR-3440), so there is no teammate tier or carried-shell guard to
 * declare.
 */
export const RUNTIME_GUARDS = ['protectedPaths', 'ownFolder'] as const;

/** One of {@link RUNTIME_GUARDS}. */
export type RuntimeGuard = (typeof RUNTIME_GUARDS)[number];

/** See {@link RuntimeCapabilities.guards}. */
export type RuntimeGuards = Readonly<Partial<Record<RuntimeGuard, boolean>>>;

/**
 * Whether a runtime enforces one safety guard. Fails closed: no capabilities,
 * no `guards`, a missing key or any value but `true` all read as no guard.
 *
 * @param capabilities - The runtime's declared capabilities, if known.
 * @param guard - The guard to ask about.
 */
export function declaresGuard(
  capabilities: Pick<RuntimeCapabilities, 'guards'> | null | undefined,
  guard: RuntimeGuard
): boolean {
  return capabilities?.guards?.[guard] === true;
}

/**
 * The request formats the DorkOS credits endpoint can serve, one per vendor API
 * a runtime already speaks, each matching one endpoint on the minted token
 * (`@dork-labs/cloud-api` `InferenceEndpointsSchema`):
 *
 * - `anthropic-messages` — `endpoints.anthropicMessages` (Claude Code).
 * - `openai-chat-completions` — `endpoints.openaiChat` (OpenCode).
 * - `openai-responses` — `endpoints.openaiResponses` (Codex, which no longer
 *   speaks chat completions). That endpoint is optional on the token: until
 *   the service sends it, the format is not served and a runtime that speaks
 *   only it is reported as not wired, so nothing offers credits for it.
 *
 * Which endpoint serves a format, and whether it is served at all, is answered
 * in one place (`services/core/cloud/credits-inference.ts`).
 */
export const RUNTIME_CREDITS_PROTOCOLS = [
  'anthropic-messages',
  'openai-chat-completions',
  'openai-responses',
] as const;

/** One of {@link RUNTIME_CREDITS_PROTOCOLS}. */
export type RuntimeCreditsProtocol = (typeof RUNTIME_CREDITS_PROTOCOLS)[number];

/** See {@link RuntimeCapabilities.credits}. */
export interface RuntimeCreditsSupport {
  /** The protocol this runtime speaks to the credits endpoint. */
  protocol: RuntimeCreditsProtocol;
  /** Additional formats this runtime can select explicitly. Absent means protocol only. */
  supportedProtocols?: readonly RuntimeCreditsProtocol[];
  /**
   * What a change of the runtime's credits choice reaches, so every surface
   * that offers the choice can say so truthfully:
   *
   * - `conversation` — new conversations follow the choice; one already going
   *   stays on whatever it started on (Claude Code, Codex: a conversation
   *   lives in the account folder or home that paid for it).
   * - `runtime` — the whole runtime moves, conversations already going
   *   included (OpenCode, whose one sidecar is restarted on the other side),
   *   so a switch is refused while any of its turns is running.
   */
  scope: 'conversation' | 'runtime';
  /**
   * What a person does not get on credits that they would on their own
   * sign-in, as one plain sentence. Every client surface that can move the
   * runtime onto credits shows it beside the choice, read through
   * `useCreditsCaveats` (`entities/runtime`): the runtime card's Runs on, "Use
   * credits for", the default-first credits card (and its "chosen" line), the
   * "You're ready" status after it, and the notice when a new link filled a
   * gap. Absent when nothing is missing.
   */
  caveat?: string;
}

/**
 * How warm a session's backing process is, for a runtime that keeps one alive
 * between turns (spec `persistent-session-runtime` §4.1).
 *
 * - `cold` — no process. Either none was ever started, or it was given back;
 *   the two are indistinguishable to a person, because the next message resumes
 *   the conversation either way.
 * - `warming` — a process is booting and cannot take a message yet.
 * - `warm` — a process is up with no turn open. This is the state the whole
 *   idea exists for, and it reports presence `idle`, never `streaming`.
 * - `running` — a turn is open on the warm process.
 * - `crashed` — the process died on its own; the next message starts a fresh
 *   one and resumes.
 */
export type SessionWarmth = 'cold' | 'warming' | 'warm' | 'running' | 'crashed';

/** A session a runtime holds live, as {@link AgentRuntime.endSessionsWhere} offers it. */
export interface LiveSessionRef {
  /** The session, in the id the runtime holds it under. */
  sessionId: string;
  /** Where it runs, when the runtime knows. */
  cwd: string | undefined;
}

/**
 * Ask an {@link AgentRuntime.endSessionsWhere} picker about one session. A
 * picker that throws passes the session over, so one bad answer never stops a
 * runtime from ending the rest.
 *
 * @param belongs - The caller's picker
 * @param session - The session to ask about
 */
export function picksSession(
  belongs: (session: LiveSessionRef) => boolean,
  session: LiveSessionRef
): boolean {
  try {
    return belongs(session);
  } catch {
    return false;
  }
}

/** Options for creating or resuming a session. */
export interface SessionOpts extends SessionSettings {
  /**
   * Required here: callers resolve the effective mode
   * (per-send override → persisted → runtime default) before creating.
   *
   * Widened from the narrow enum, not just made required: every rung of that
   * ladder carries a RUNTIME-declared id (`test-mode`'s default is
   * `always-allow`), so the id is a {@link PermissionModeId} the same way it is
   * everywhere else it travels (DOR-885).
   */
  permissionMode: PermissionModeId;
  cwd?: string;
  hasStarted?: boolean;
  /**
   * True when nobody is watching this session — a scheduled task run.
   *
   * A prompt raised in an unattended session is refused at the ten-minute
   * countdown instead of waiting for somebody to answer it, because a wait is a
   * promise that somebody will come back and there is nobody here to keep it
   * (spec `ask-parks-on-timeout` §7). Absent, the default, means a person may
   * well be watching.
   *
   * Advisory: a runtime with no approval channel of its own simply ignores it.
   */
  unattended?: boolean;
}

/**
 * A folder a turn may reach without standing in it (spec `agent-home-desk` §4).
 * Validated by `@dorkos/shared/directory-grants`.
 */
export interface DirectoryGrant {
  /** Absolute, `realpath`-resolved. Never the turn's own cwd, never inside it. */
  path: string;
  /** `write` lets file tools create and change files there; `read` asks the backend to refuse them. */
  access: 'read' | 'write';
}

/** Display provenance for one turn; relay subjects are labels, never verified sender identities. */
export type TurnStarter =
  | 'person'
  | 'telegram'
  | 'slack'
  | 'webhook'
  | 'agent-message'
  | 'outside-message'
  | 'agent'
  | 'room-messages'
  | 'refused-schedule'
  | 'unknown';

/** An installed command resolved for this exact, already-owned turn. */
export interface PackageCommandInvocation {
  reference: string;
  name: string;
  arguments: string;
  /** Original words of an explicit picker selection, before runtime context is added. */
  selectedInput?: string;
  /** Workspace uploads verified for the original selected input. */
  attachments?: PackageCommandAttachment[];
  /** Retire the queue row immediately before the exact selected request goes on the wire. */
  beforeNativeDispatch?(): void;
}

/** Refuse the exact installed command without sending its words as text (DOR-4440). */
export class PackageCommandUnavailableError extends Error {
  /** Say which command could not run. */
  constructor() {
    super('This installed command isn’t available here.');
    this.name = 'PackageCommandUnavailableError';
  }
}

/** Options for sending a message to a session. */
export interface MessageOpts extends SessionSettings, HomeSkillReference {
  /** Verified package choice; the runtime still owns the native turn boundary. */
  packageCommand?: PackageCommandInvocation;
  /** The current send’s starter, for notices only. Never read from message content or persisted as a session origin. */
  turnStarter?: TurnStarter;
  /**
   * The run record this send belongs to, when the dispatcher has one. Unset
   * with no run record; never a stand-in id.
   */
  runId?: string;
  cwd?: string;
  /** Task-scoped Claude Code allow rules for this turn only; never persisted. */
  taskApprovedAllow?: readonly string[];
  systemPromptAppend?: string;
  /**
   * Folders this turn may reach beyond its cwd, recomputed by the dispatcher for
   * every turn. A runtime hands exactly this set to its backend on this turn — a
   * grant absent here is absent from the turn, even if an earlier turn of the
   * same session carried it. Absent means none.
   *
   * File tools only: a shell command reaches whatever its permission mode
   * allows on every runtime, grant or not. The shared runtime conformance suite
   * pins that each runtime hands the set per turn (`agent-home-desk` §4.6).
   */
  additionalDirectories?: readonly DirectoryGrant[];
  /**
   * Neutral additional-context bag for this turn (git_status, ui_state,
   * queue_note, env, relay_context). Delivered OUT-OF-BAND relative to
   * `content`: the adapter MUST NOT mutate `content`, and injected context
   * MUST NEVER render as user-authored text (the adapter strips its tags on
   * render). The server owns WHAT context exists; the adapter owns HOW it is
   * rendered. See ADR-0273.
   */
  additionalContext?: AdditionalContext;
  /**
   * Where this turn is happening, when a ROOM triggered it — routing metadata,
   * never prompt context (spec `room-canvas` §5.3).
   *
   * It is what lets a `control_ui` call taken inside a room turn land on the
   * ROOM's shared canvas instead of on one agent's private session stream, and
   * all three of its fields have to be server-derived: `roomContext` carries the
   * room id but deliberately no member ids (a member is addressed by handle), and
   * an opaque routing id has no business in a prompt at all.
   *
   * **A runtime that honours this must assign it UNCONDITIONALLY, `undefined`
   * included.** A marker that is set and never cleared would make every later
   * direct turn in that session write to a channel — a person's own
   * `open_canvas` landing in a room they are not looking at.
   *
   * Absent on every turn a room did not trigger, which is most of them.
   */
  roomTurn?: {
    /** Display-only source of the messages this turn answers, stamped by the room dispatcher. */
    turnStarter?: TurnStarter;
    /** The room the turn is answering in. */
    roomId: string;
    /** The acting agent's author id IN THAT ROOM — what a document is attributed to. */
    authorId: string;
    /** The room turn's dispatch id. The per-turn canvas ceiling is counted against it. */
    turnId: string;
    /**
     * Where the turn is standing — always the agent's home for a room turn
     * (spec `agent-home-desk` §5.1) — so a canvas document that names a file by
     * a RELATIVE path records the folder that path was resolved against.
     */
    cwd?: string;
    /**
     * This agent's own copy of the room's files, when the room has files of its
     * own. The turn does not stand in it; it reaches it through a folder grant
     * ({@link MessageOpts.additionalDirectories}). Carried so a canvas document
     * that names a file by an ABSOLUTE path inside it is labelled as this
     * agent's copy without a rooms lookup (spec `agent-home-desk` §5.6).
     */
    worktree?: string;
    /**
     * The directory of the agent this turn is FOR — its home.
     *
     * Runtimes resolve the turn's identity against it (DOR-2091): a folder that
     * resolves to another agent's home is refused, so a turn for one agent can
     * never be minted another's identity. Server-derived, like every field
     * here, and generalised by {@link MessageOpts.forAgent}.
     */
    agentPath?: string;
    /**
     * Commits this agent's working copy has that the room's `main` does not, as
     * the dispatcher measured them for THIS turn.
     *
     * Carried on the marker rather than measured again where it is used, because
     * the measurement is a `git` call and the one place that can take it has
     * already taken it. `null` — or absent — means NOT MEASURED, which is a
     * different claim from "level with the room" and must not collapse into it.
     */
    aheadOfMain?: number | null;
    /**
     * True when a space member who is not this install's owner started the
     * turn: a teammate (DOR-2955). Counts the turn against the space's monthly
     * limit, and lowers nothing. Assigned with the rest of this marker, on every
     * send.
     */
    teammate?: true;
    /**
     * True when a message this turn answers was written by anyone but a person
     * on this machine: a stranger in a bridged chat, a space member, another
     * agent (DOR-2955). The words then reach the model as words only: a
     * runtime that honours it never runs them as a command and never expands a
     * file reference in them.
     */
    untrustedText?: true;
    /**
     * True when this is the seat chat's first turn: the chat had no row before this launch
     * (DOR-5645, Security's condition 1). Only such a seat's room turns can count as started by
     * the team: an older seat's history may hold a stranger's words nothing remembers. Set by the
     * room launch alone.
     */
    firstTurn?: true;
  };
  /**
   * The home of the agent this turn is dispatched AS, when a server path names
   * one (a room, a relay binding, a scheduled task). Server-derived, never from
   * a client.
   *
   * Runtimes resolve the turn's identity against it (spec `agent-home-desk`
   * §3.1): a folder that resolves to a different agent's home is refused, and
   * a folder that resolves to no home carries this agent's identity. It
   * generalises `roomTurn.agentPath`, which runtimes read when this is absent.
   */
  forAgent?: string;
  /**
   * Title to assign the session on its first turn, skipping auto-generation.
   * Useful for sessions with a known purpose (e.g. Tasks- or relay-initiated runs).
   * Only honored on the first turn — ignored once the session has started.
   */
  title?: string;
  /**
   * How this message should reach a session that is ALREADY RUNNING a turn.
   * Absent means `'queue'`, the disposition every runtime supports. Ignored
   * when the session is idle — see {@link MessageDisposition}.
   */
  disposition?: MessageDisposition;
  /**
   * The server-minted id of the message being delivered.
   *
   * **Correlation is by id and NEVER positional.** A runtime with a persistent
   * session coalesces a dequeued batch into ONE turn, so three dispatched ids
   * can share a single `result` — "the nth result answers the nth message" is
   * false the first time two messages are dequeued together. Anything that
   * needs to know which message a piece of output belongs to must carry this id
   * through and match on it.
   */
  messageId?: string;
  /**
   * Which billing account this LAUNCH should run on, as a registry id — the
   * top rung of the claude-code account ladder (ADR 260821-205323).
   *
   * The server sets it only on the send that CREATES a claude-code session, and
   * only from a person's explicit pre-launch choice; every other runtime ignores
   * it, as does any later send. It is consumed at spawn time and stored nowhere:
   * once a session exists, its account is derived from its transcript's on-disk
   * root and cannot be moved (ADR 260801-204127).
   */
  accountHint?: string;
  /**
   * True when nobody can answer a DorkOS approval card inside THIS turn: a
   * scheduled run the timer fired, a turn a chat binding or another agent's
   * message started, a connector event (spec `agent-permissions` D6). A
   * capability call that needs a person then returns `approval_required` at
   * once instead of holding the turn open for ten minutes nobody is watching;
   * the card still reaches the inbox, and the verdict wakes the session when
   * somebody answers.
   *
   * Per TURN, and a runtime that honours it assigns it on every send, so a
   * warm session a person later talks to holds again. Advisory: a runtime with
   * no in-session hold simply ignores it.
   */
  unattendedApprovals?: boolean;
  /**
   * True when nobody can answer an ask raised in THIS turn: a question, a tool
   * approval or an MCP elicitation is refused the moment it is raised, as in a
   * session created with `SessionOpts.unattended` (an automatic carry-over to
   * another account sends it on its first turn).
   *
   * Per TURN, unlike `SessionOpts.unattended`: a runtime that honours it
   * assigns it on every send, so a person's next message in the same session
   * asks and waits as usual. Advisory: a runtime with no approval channel of
   * its own ignores it.
   */
  unattended?: boolean;
  /**
   * Where this turn happens when no room set it: a scheduled task's run or an
   * agent's heartbeat. Routing metadata for the turn-context record only, never
   * prompt context, and server-derived. Absent means a room (from
   * {@link roomTurn}) or a chat. Runtimes pass it through to the record.
   */
  contextPlace?: 'task' | 'heartbeat';
  /**
   * The loosest level THIS turn may run at, whatever the session is set to
   * (spec `trusted-by-default-flip` §4, "power flows downstream, never up").
   *
   * Sent when the message that started the turn came from somebody whose own
   * level is lower than the conversation's: another agent's room post (its
   * live level), or a stranger's message (`'runtime-default'`, the mode the
   * runtime starts in when nobody chose one). A conversation that already runs
   * at Full autonomy must not hand that to whoever writes into it next.
   *
   * Per TURN and NOT advisory: every runtime assigns it on every send, runs the
   * turn at the stricter of its own mode and this one, and never writes it to
   * the session's stored settings, so the next turn a person starts runs at
   * the level they chose. Applied with `clampModeToCeiling` from
   * `@dorkos/shared/permission-semantics`.
   */
  permissionCeiling?: TurnPermissionCeiling;
  /**
   * The `'runtime-default'` bound in {@link permissionCeiling} is a
   * continuation's hold (DOR-3203), not a stranger's words: a turn that picks
   * a chat up on its own while the chat's latest turn was held (an approval's
   * answer, a resume, a wake after a restart). It clamps the turn's power, so
   * the turn does not record itself as held. It marks nothing by itself: a hold
   * an earlier process left comes with {@link carriedMarks} beside it. Runtimes
   * ignore it; the turn-level record reads it.
   */
  continuationHold?: true;
  /**
   * DorkOS started this turn on its own to carry the chat on (`ceilingForCarryOn`): an approval's
   * answer, a finished sign-in, background work that ended, an account's reset, a restart. Its
   * bound was read when the turn was saved, so it is read again as the turn starts, and the two
   * are joined: never looser than either. Server-derived, never from a client. Runtimes ignore it.
   */
  continues?: true;
  /**
   * A mark this turn carries, apart from any ceiling: a spin-off's network hold
   * reaching the room seat it reports to (DOR-3561), or, with DOR-3858's boot
   * flag on, a message from someone other than the owner in a bound chat or a
   * room. Recorded on the turn's level, so every raise gate refuses the
   * turn on its own, and it lowers nothing: the turn keeps its level for
   * everything else. Server-derived, never from a client. Runtimes ignore it;
   * the turn-level record reads it.
   */
  carriedMarks?: { readonly outsider?: true };
  /**
   * `'outside'` when what started this turn says its words are never the owner's or one of our
   * agents': a mini app's message or start, a watcher's wake, a connected app's event, an outside
   * agent (`wordsFromOrigin`), or a room post or chat-app message someone else wrote.
   * Server-derived from the turn's origin or its author, never from a client. A
   * runtime that labels where a message's words came from (Claude Code's SDK `origin`) reads it;
   * it lowers nothing. `'program'` when a program's own key sent them (`wordsFromSender`): the
   * key's level says how they are read, not the mark every such turn carries. Absent says nothing
   * either way: the send's marks still decide.
   */
  wordsFrom?: 'outside' | 'program';
  /** The words go to the model exactly as typed (`wordsGoAsTyped`); absent, as words only. */
  asTyped?: true;
  /**
   * The mode THIS turn starts from in place of the session's stored one: its
   * agent's current level, for a chat that follows its agent up (DOR-3175).
   * Set only at the registry's seam (`agent-level-bound.ts`), only for a chat a
   * person never set a mode on, that nothing outside reached and nothing
   * marked, and only when the level is looser than the stored mode.
   *
   * Per TURN and never written to the session's stored settings: the stored
   * mode stays what it was, and a later lower level holds the next turn down
   * again. Still held to {@link MessageOpts.permissionCeiling}. A runtime with
   * no per-session mode ignores it.
   */
  levelPermissionMode?: PermissionModeId;
  /**
   * The caller can wait rather than have this send end the agent's background
   * work (spec `warm-process-lifecycle` D2, DOR-2065). Present only when the
   * caller has not shown the turn yet and can put the message back in line.
   *
   * A runtime that implements {@link AgentRuntime.switchWhenReady} answers it
   * on EVERY send, exactly once, before its stream yields anything: `proceed()`
   * when the turn may start, or `hold(waitingOn)` — and then ends the stream
   * without yielding — when starting it would restart a process whose helpers,
   * Monitors or background commands are still running. Any other runtime
   * ignores it.
   */
  dispatchHold?: DispatchHoldHandshake;
}

/**
 * Options for fulfilling a runtime command intent — a turn's {@link MessageOpts}
 * plus the intent's optional trailing instructions.
 */
export interface CommandIntentOpts extends MessageOpts {
  /**
   * Trailing instructions the user typed after the intent token (e.g.
   * `/compact focus on the API changes` → `'focus on the API changes'`).
   * Runtimes whose native mechanism accepts guidance forward them verbatim
   * (claude-code appends them to the bare `/compact`); runtimes whose mechanism
   * takes no instruction (opencode's `session.summarize`, codex's
   * `thread/compact/start`, test-mode's synthetic boundary) ignore them — an
   * honest per-runtime difference, not an error.
   */
  instructions?: string;
}

/**
 * The two ways a message can reach a session WITHOUT opening a turn of its own
 * (spec `persistent-session-runtime` §2.3). Both are non-turn-opening by
 * definition — a `queue` disposition opens a turn and so is not here.
 *
 * - `'steer'` reaches a turn that is ALREADY running and joins it.
 * - `'stage'` reaches the transcript without provoking any turn at all.
 */
export type DeliverMode = 'steer' | 'stage';

/** Inputs for {@link AgentRuntime.deliverIntoTurn}. */
export interface DeliverIntoTurnOpts extends Pick<MessageOpts, 'wordsFrom' | 'asTyped'> {
  /** `'steer'` reaches the live turn; `'stage'` reaches the transcript only. */
  mode: DeliverMode;
  /**
   * The server-minted correlation id for this delivery (see
   * {@link MessageOpts.messageId}). A steer joins a turn whose `result` is
   * matched back by id, so the id is how the runtime tells the steered message
   * apart from the one that opened the turn.
   */
  messageId: string;
  /**
   * The neutral additional-context bag, assembled server-side EXACTLY as for a
   * turn (ADR-0273). The adapter renders it out of band; it never mutates
   * `content`, and injected context never renders as user-authored text.
   */
  additionalContext?: AdditionalContext;
}

/**
 * The receipt {@link AgentRuntime.deliverIntoTurn} returns — what the runtime
 * did, never a stream. A steer's resulting events surface on the ALREADY-open
 * turn's stream, which is why this is a receipt and not a generator (see the
 * method's own docs, trap (a)).
 */
export interface RuntimeDeliveryResult {
  /** True when the content reached the backend. */
  delivered: boolean;
  /**
   * Why not, present only when `delivered` is false.
   *
   * - `'no-open-turn'` — a steer arrived with no turn open to join (either none
   *   was ever open, or it closed between acceptance and delivery).
   * - `'no-free-program'` — the chat has no program and every one is busy, so a
   *   staged note goes with its next turn.
   * - `'stream-closed'` — the process's input stream had already ended, so
   *   nothing could be pushed into it.
   * - `'unsupported'` — this runtime does not implement the requested mode.
   */
  reason?: 'no-open-turn' | 'stream-closed' | 'unsupported' | 'no-free-program';
}

/**
 * Who answered a prompt, for the receipt every other window draws.
 *
 * Shared by all three ways of answering — a permission prompt, a question, an
 * elicitation — because they are one object to whoever is being asked, and a
 * receipt that named the answerer for one of them and not the others would read
 * as a bug rather than as a distinction.
 *
 * The runtime never invents this. Only the caller that took the answer knows who
 * gave it, so it is passed in; a runtime with nobody to name simply omits it and
 * the receipt says "Already answered at 2:01" instead.
 */
export interface InteractionAnswerOptions {
  /**
   * A label for the person who answered, when the caller knows one — the name
   * this install knows them by. Never an id, and never a placeholder: the
   * receipt prints it verbatim, so an unknown answerer is better left unnamed.
   */
  answeredBy?: string;
}

/**
 * How a tool-approval decision was made, beyond allow-versus-deny.
 *
 * One object rather than two trailing positional flags, because the two fields
 * belong to opposite answers: `alwaysAllow` only means something on an
 * approval, `denyReason` only on a refusal. A caller passes the one that fits
 * its answer instead of padding the other with `undefined`.
 */
export interface ToolDecisionOptions extends InteractionAnswerOptions {
  /**
   * Approve persistently — forwards the runtime's own permission suggestions so
   * the same call is not asked about again. Ignored on a denial.
   */
  alwaysAllow?: boolean;
  /**
   * On a card that offered a whole MCP server, which the person meant
   * (DOR-4101). Anything but `server` narrows the grant to the one tool.
   */
  alwaysAllowBreadth?: 'tool' | 'server';
  /**
   * Why the person refused, in their own words, delivered to the agent with the
   * denial so it can adjust rather than retry. Ignored on an approval, and
   * absent whenever nobody said anything — the transcript receipt only claims
   * the agent was told why when this was actually carried.
   */
  denyReason?: string;
}

/**
 * What a session update settled as — and, for the one field where the
 * difference is a safety matter, whether it reached the turn already running.
 *
 * A settings write is persisted before the running turn is told about it
 * (write-through, ADR-0260), so "saved" and "in force right now" are two
 * different facts. They only ever diverge for a moment, and only when a turn is
 * in flight — but for a permission mode the person just TIGHTENED, that moment
 * is the one they were trying to prevent. A runtime that cannot confirm the
 * change reached the running turn says so here rather than letting the caller
 * report a change that has not taken.
 */
export interface SessionUpdateResult {
  /** False when the session does not exist. */
  updated: boolean;
  /**
   * The new permission mode is saved, but the turn already running keeps the
   * looser one it started under — it applies from the next reply.
   *
   * Set ONLY when the change was a tightening (the agent must now ask more, or
   * may reach less far) that the running turn did not confirm. A loosening in
   * the same position is left unreported on purpose: it costs a few extra
   * approval prompts for the rest of one turn and corrects itself, while a
   * tightening leaves the agent holding permissions the person just withdrew.
   */
  permissionModePendingUntilNextTurn?: boolean;
}

/**
 * Universal contract for agent backends.
 *
 * All session lifecycle, messaging, storage queries, and synchronization operations
 * are expressed through this interface. Routes and services depend only on
 * `AgentRuntime`, never on a specific implementation like `ClaudeCodeRuntime`.
 */
export interface AgentRuntime extends SessionFolders, ChatProcessOwner {
  /** Present only when this runtime can carry an installed command through its normal turn. */
  resolvePackageCommand?(cwd: string | undefined, name: string): Promise<string | undefined>;
  /** Read an explicit command's original input for an exact, accepted native user message. */
  readAcceptedCommandInput?(
    cwd: string,
    sessionId: string,
    messageId: string
  ): Promise<PackageCommandRetryInput | undefined>;

  /** Runtime type identifier, e.g. 'claude-code' */
  readonly type: string;

  // --- Session lifecycle ---

  /** Create or resume a session. */
  ensureSession(sessionId: string, opts: SessionOpts): void;
  /** Its process limit and session records, when this backend keeps warm processes (DOR-5754). */
  getProcessCapacity?(): ProcessCapacity;

  /** Return true if the session is currently tracked in memory. */
  hasSession(sessionId: string): boolean;

  /**
   * Fork a session, creating a new independent copy of the conversation.
   *
   * @param projectDir - Project directory for transcript lookup
   * @param sessionId - Session to fork
   * @param opts - Optional fork parameters, and what to do the moment the copy exists
   * @returns The new forked session, or null if the source session was not found
   */
  forkSession(
    projectDir: string,
    sessionId: string,
    opts?: ForkSessionOpts
  ): Promise<Session | null>;

  /**
   * Update mutable session fields.
   *
   * Never throws on a live-delivery failure: the choice is persisted first and
   * applies on the next turn either way (ADR-0261). What the result carries is
   * whether it also reached the turn already running — see
   * {@link SessionUpdateResult}.
   *
   * The changed fields are {@link SessionSettings} itself — the same shape the
   * update request carries and the settings store persists — rather than a
   * fourth hand-written copy of those four keys that could drift from it.
   */
  updateSession(
    sessionId: string,
    opts: SessionSettings
  ): SessionUpdateResult | Promise<SessionUpdateResult>;

  /**
   * Rename a session by setting a custom title.
   * Persists to the SDK's JSONL via `renameSession()`.
   *
   * @param sessionId - Session to rename
   * @param title - New display title
   * @param projectDir - Project directory for JSONL resolution
   */
  renameSession(sessionId: string, title: string, projectDir: string): Promise<void>;

  // --- Messaging ---

  /**
   * Send a user message and stream back response events.
   *
   * Single-flight per session: callers must not invoke `sendMessage`
   * concurrently for the same `sessionId` — the server's trigger-turn session
   * lock enforces this, so adapters may assume it.
   *
   * @param sessionId - The session to send the message to
   * @param content - User message text
   * @param opts - Optional overrides for permission mode, cwd, and system prompt
   */
  sendMessage(sessionId: string, content: string, opts?: MessageOpts): AsyncGenerator<StreamEvent>;

  /**
   * Fulfill a RUNTIME-fulfilled command intent (currently `compact`) for a
   * session, expanding the neutral intent into the runtime's native mechanism
   * (ADR-0273; e.g. Claude sends a bare `/compact`, OpenCode calls
   * `session.summarize`). Yields the resulting StreamEvents so the server drives
   * them through the durable session projector exactly like a turn — the client
   * learns of the compaction via `GET /api/sessions/:id/events` (e.g. a
   * `compact_boundary`). Called ONLY when
   * `getCapabilities().commandIntents[intent].supported`; a runtime that does
   * not support the intent may throw a typed unsupported error.
   *
   * @param sessionId - Target session.
   * @param intent - The runtime-fulfilled intent id.
   * @param opts - cwd, per-turn options, and the intent's optional trailing
   *   instructions ({@link CommandIntentOpts}).
   */
  executeCommandIntent(
    sessionId: string,
    intent: RuntimeCommandIntentId,
    opts?: CommandIntentOpts
  ): AsyncGenerator<StreamEvent>;

  // --- Interactive flows ---

  /**
   * Approve or deny a pending tool call.
   *
   * @param sessionId - Target session
   * @param toolCallId - The tool call to approve/deny
   * @param approved - Whether to approve (true) or deny (false)
   * @param options - How the decision was made; see {@link ToolDecisionOptions}
   * @returns false if the session or interaction was not found
   */
  approveTool(
    sessionId: string,
    toolCallId: string,
    approved: boolean,
    options?: ToolDecisionOptions
  ): boolean;

  /**
   * Submit answers to a pending structured-question interaction.
   *
   * Answers use DorkOS's **canonical, runtime-neutral** format: keyed by question
   * **index** (`"0"`, `"1"`, …, matching the `question_prompt` event's `questions`
   * order), with each value the user's answer as a display string — multi-select
   * selections joined with `", "`. Each runtime translates this canonical shape
   * into whatever its backend expects (the Claude adapter, for example, re-keys by
   * question text). Keeping the translation inside the runtime keeps this contract
   * portable across backends.
   *
   * @param sessionId - Target session
   * @param toolCallId - The question tool call to answer
   * @param answers - Canonical answers keyed by question index
   * @param options - Who answered; see {@link InteractionAnswerOptions}
   * @returns false if the session or interaction was not found
   */
  submitAnswers(
    sessionId: string,
    toolCallId: string,
    answers: Record<string, string>,
    options?: InteractionAnswerOptions
  ): boolean;

  /**
   * Submit a response to an MCP elicitation prompt.
   *
   * @param sessionId - Target session
   * @param interactionId - The elicitation interaction to respond to
   * @param action - Accept, decline, or cancel the elicitation
   * @param content - Form field values (form mode only)
   * @param options - Who answered; see {@link InteractionAnswerOptions}
   * @returns false if the session or interaction was not found
   */
  submitElicitation(
    sessionId: string,
    interactionId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
    options?: InteractionAnswerOptions
  ): boolean;

  /**
   * Stop a running background task (agent or bash command).
   *
   * Answers the same {@link InterruptReceipt} vocabulary `interruptQuery` does,
   * for the same reason: a boolean cannot tell "there was no such task" from
   * "the runtime declined and it is still running". A runtime with no
   * addressable background tasks answers `not-running` / `no-open-turn` —
   * honest, and not a failure.
   *
   * @param sessionId - Target session
   * @param taskId - The background task to stop
   * @returns A receipt naming which of the five endings the stop reached
   */
  stopTask(sessionId: string, taskId: string): Promise<InterruptReceipt>;

  /**
   * Stop every background task the chat's runtime holds: work from earlier
   * replies as well as the current one (DOR-3844, "Stop all background
   * work"). A person's door only; an agent stops its own tasks with its own
   * tools.
   *
   * Answers what became of the work, never a count that could read as "zero
   * stopped" ({@link BackgroundStopAnswer}). Optional: a runtime that cannot
   * list a chat's background work omits it, and the computer face answers
   * `unsupported` for it.
   *
   * @param sessionId - The chat, in any id it answers to.
   */
  stopBackgroundWork?(sessionId: string): Promise<Exclude<BackgroundStopAnswer, 'unsupported'>>;

  /**
   * Interrupt the active query for a session.
   *
   * **Returns a receipt, never a boolean** (spec `runtime-interrupt-receipts`).
   * The boolean it replaced was `true` for two endings that are not the same
   * ending — the agent heard the stop and stopped, and DorkOS gave up waiting
   * and killed the process — and `false` for three more that are not the same as
   * each other. Callers read the receipt through `turnEnded` and
   * `worthRetrying`, never by string equality, and the client's copy follows the
   * stop-requested rule: "stopped" is only said about an ending DorkOS observed.
   *
   * **An adapter MUST NOT throw for an ordinary refusal** — `failed` /
   * `delivery-failed` is the receipt for that, matching the rule ADR
   * `260816-143752` set for {@link AgentRuntime.deliverIntoTurn}. Every mapping
   * is gated by `runtimeConformance` (cases I1–I5), so a new adapter cannot omit
   * one.
   *
   * @param sessionId - Target session
   * @returns A receipt naming which of the five endings the stop reached
   */
  interruptQuery(sessionId: string): Promise<InterruptReceipt>;

  /**
   * Deliver a message into a session WITHOUT opening a turn of its own.
   *
   * Three things about this are traps, and each one is why the signature is the
   * shape it is:
   *
   * (a) **It returns a RECEIPT, not a generator.** A `'steer'`'s resulting
   *     events surface on the turn's ALREADY-open stream — the one another
   *     `feedProjector` call is already consuming as that turn. Returning a
   *     second turn-shaped `AsyncGenerator<StreamEvent>` here would mean two
   *     `feedProjector` calls fighting over one turn, so this hands back only
   *     what happened.
   * (b) **It is called ONLY when the matching capability is declared**
   *     (`supportsSteer` for `'steer'`, `supportsContextStaging` for `'stage'`).
   *     It is optional on the interface so a runtime that can do NEITHER simply
   *     omits it; the server's degradation ladder covers the gap, and a missing
   *     implementation is never an error the person sees.
   * (c) **It MUST NOT throw for an ordinary refusal.** No open turn, a closed
   *     stream, an unsupported mode — all are reported as
   *     `{ delivered: false, reason }`, because the server's job is to degrade
   *     (queue it instead, fold it into the next turn) rather than fail the
   *     person's message. A throw is reserved for a genuine fault, exactly as it
   *     is for {@link sendMessage}.
   *
   * `content` is the person's text, PRISTINE — never mutated. Any context rides
   * `opts.additionalContext` and is rendered out of band (ADR-0273). A steer is
   * a WRITE, subject to the SAME authorization as {@link sendMessage}: the
   * caller must be entitled to write to the session, and the server enforces
   * that before calling this.
   *
   * @param sessionId - Target session
   * @param content - The user's text, pristine; context rides `opts`
   * @param opts - The mode, the correlation id, and the neutral context bag
   * @returns A receipt saying whether the content reached the backend, and why
   *   not when it did not
   */
  deliverIntoTurn?(
    sessionId: string,
    content: string,
    opts: DeliverIntoTurnOpts
  ): Promise<RuntimeDeliveryResult>;

  /**
   * Whether a steer sent to THIS session right now could actually join its live
   * turn — the per-session half of the per-runtime {@link
   * RuntimeCapabilities.supportsSteer}.
   *
   * The two are different questions, and conflating them is how a person gets
   * offered a cut-in that silently becomes an ordinary follow-up (DOR-1268).
   * `supportsSteer` says the ADAPTER can steer; this says whether the mechanism
   * that does it is actually under this session. Claude Code is the case that
   * forced the split: steering rides the persistent pump's held input stream, so
   * a session on the resume path — how a default install ships — has nothing to
   * push into, however capable the adapter is.
   *
   * Optional: a runtime whose steering is uniform across its sessions omits it,
   * and every consumer reads the absence as `supportsSteer`. It answers about
   * the MECHANISM, not about the moment: `true` on a session with no turn open
   * means "a turn here would be joinable", not "a turn is open".
   *
   * @param sessionId - Session to report on; either id a caller might hold
   */
  canSteerSession?(sessionId: string): boolean;

  /**
   * Whether a stage sent to THIS session right now could reach the runtime's own
   * transcript — the per-session half of the per-runtime {@link
   * RuntimeCapabilities.supportsContextStaging}, and the exact counterpart of
   * {@link canSteerSession}.
   *
   * `supportsContextStaging` says the ADAPTER can append to its transcript; this
   * says whether the seam that does it is under this session right now. Claude
   * Code forced the split a second time (DOR-1307): its native stage rides the
   * persistent pump's held input stream, so a session on the resume path — how a
   * default install ships — has no transcript to append to. Answering `false`
   * there is what keeps the server from asking, because the adapter's only way to
   * say yes would be to START a process the operator never opted into.
   *
   * **A `false` is not a refusal.** The server folds the words into the next
   * dispatch instead (ADR-0273's neutral context bag) and reports
   * `degradedBecause: 'not-stageable'`, so a stage always lands. That is the
   * difference from {@link canSteerSession}, whose `false` means the composer
   * should not offer a cut-in at all: a fold is a real, useful answer, so Add
   * context stays offered on both paths and this method never reaches the client.
   *
   * Optional: a runtime whose staging is uniform across its sessions omits it,
   * and every consumer reads the absence as `supportsContextStaging`. It NARROWS
   * that flag and never widens it — a runtime declaring `false` has no stageable
   * session, and the server checks the flag first either way.
   *
   * @param sessionId - Session to report on; either id a caller might hold
   */
  canStageSession?(sessionId: string): boolean;

  /**
   * End a turn this session has left open, so the turn about to start does not
   * inherit it (DOR-1295).
   *
   * Called by the server ONCE per turn, before that turn's `turn_start` is
   * minted. Ordinary turns answer `false` — nothing was open — and pay one
   * method call.
   *
   * Optional, and only a runtime that can leave a turn open needs it. A backend
   * whose turn is bounded by the stream it hands back cannot strand one, so it
   * omits this and the server reads the absence as "nothing to settle".
   *
   * Three things a runtime that implements it owes the caller, all three held to
   * by conformance C8:
   *
   * - **The abandoned turn must still terminate on the session's stream.** The
   *   person watched a turn start; it has to be seen to end, as a failure. This
   *   settles it, it never hides it.
   * - **It must not throw for a session it knows nothing about**, including one
   *   that has never had a turn. Ending a turn nobody can finish is a repair,
   *   and a repair may not be the thing that fails the next message.
   * - **The answer is honest**: `false` when there was nothing to settle. It is
   *   the runtime's own account of what it did, read by the server for the log
   *   line that explains why a person's previous reply just went red. The
   *   server does NOT decide whether to wait from it — it waits on the
   *   projection either way — so a runtime cannot skip the ordering guarantee by
   *   answering `false`, and cannot buy extra delay by answering `true`.
   *
   * @param sessionId - The session about to open a turn
   * @returns Whether an open turn was found and settled
   */
  settleOpenTurn?(sessionId: string): Promise<boolean>;

  /**
   * How warm this session's backing process is, for a runtime that keeps one
   * alive between turns.
   *
   * Optional: a runtime that starts fresh work every turn has no warm concept
   * and simply omits it, which reads as `'cold'` everywhere. A runtime that
   * implements it must answer `'cold'` for a session it holds no process for,
   * including one it has never heard of.
   *
   * Warmth is invisible to the person by design — it changes how fast a turn
   * starts, never what happens — so this exists for conformance and diagnostics
   * rather than for the UI. In particular, a WARM session is `idle`, never
   * `streaming`: it is not a turn and has nothing in progress.
   *
   * @param sessionId - Session to report on
   */
  getSessionWarmth?(sessionId: string): SessionWarmth;

  /**
   * Close a session's warm process without touching the session record or its
   * transcript.
   *
   * Idempotent, and a no-op when the session is not warm. Invisible to the
   * person: the next message resumes the conversation exactly as if the process
   * had still been there, only slower.
   *
   * **Never call it while a pending interaction is open.** A reaped process
   * cannot answer the approval the person comes back to, and
   * `INTERACTION_TIMEOUT_MS` (10 min) outlasts the warm idle window (5 min), so
   * that race is real rather than theoretical.
   *
   * @param sessionId - Session whose process should be given back
   */
  reapSession?(sessionId: string): Promise<void>;

  /**
   * End every session this runtime holds live that `belongs` picks: stop its
   * turn, stop the background work it started, and give back its process
   * (spec `audit-trail` PR5, pausing an agent everywhere).
   *
   * Live means anything that could still act: a running turn, a warm process,
   * a background helper or shell, a timer that would wake the agent. The
   * runtime answers from its OWN records, not from anything the server
   * tracked, because a warm process can open a turn nobody dispatched.
   *
   * Unlike {@link reapSession} this is not polite: it ends background work and
   * an open approval with the process. The session record and its transcript
   * stay; the next turn starts cold.
   *
   * MUST NOT throw. A session it could not end is left out of the answer, so
   * the answer counts only what really stopped. A runtime with nothing live
   * answers `[]`.
   *
   * @param belongs - Picks the sessions to end, by id and working directory
   * @param reason - Why DorkOS is ending them, so a chat whose background work
   *   this ends can say why (DOR-3844); a runtime that cannot report it ignores it
   * @returns The ids of the sessions it ended
   */
  endSessionsWhere(
    belongs: (session: LiveSessionRef) => boolean,
    reason?: SessionEndReason
  ): Promise<string[]>;

  /**
   * Subscribe to turns the AGENT started, with nothing dispatched to it (spec
   * `warm-process-lifecycle` D6).
   *
   * A runtime that holds a process between turns can produce output nobody
   * asked for: a background helper's report being delivered, or the agent
   * picking its own work back up after a reply ended. Those words are part of
   * the session and must reach its durable stream — as a turn that is truthfully
   * the agent's own (`origin: 'runtime'`), never folded into the next turn a
   * person opens.
   *
   * `events` is one turn's worth of already-mapped stream events, ending when
   * that turn does. The listener is called as the turn OPENS rather than when it
   * finishes, because whoever projects it must claim the session before a queued
   * message can be launched into the middle of it.
   *
   * Optional: a runtime whose output only ever answers a dispatch cannot produce
   * one of these and omits it. At most one listener is expected; the returned
   * function unsubscribes.
   *
   * @param listener - Told about each agent-initiated turn as it opens
   * @returns Unsubscribes the listener
   */
  onRuntimeTurn?(
    listener: (sessionId: string, events: AsyncIterable<StreamEvent>) => void
  ): () => void;

  /**
   * Whether a turn is running on this session right now, asked of the runtime
   * itself rather than of anything the server tracks (DOR-2732).
   *
   * The server's own bookkeeping — the dispatcher's in-flight slot, the
   * write-lock, the projector's open turn — sees only turns that went through it.
   * A Relay delivery and an unattended scheduled run call
   * {@link AgentRuntime.sendMessage} directly and leave none of those set, yet
   * their agent holds the same session's tools. Anything that must not start
   * work under a live turn (an agent-requested summary) asks here too.
   *
   * **Synchronous**, because the queue pump asks it under a lock and cannot
   * await. Optional: a runtime that omits it is trusted to be idle whenever the
   * server's own bookkeeping says so, which is the behaviour before it existed.
   *
   * @param sessionId - The session, in any id it answers to
   */
  isTurnOpen?(sessionId: string): boolean;

  /**
   * Whether this session owes a delivery that has not arrived yet, so the queue
   * should hold its head rather than launch it (spec `warm-process-lifecycle`
   * D6).
   *
   * A background helper that finishes announces itself before the runtime hands
   * its report over, and the hand-over opens a segment of its own. Launching a
   * queued message into that gap puts the person's words and the helper's report
   * into one turn. This is the runtime saying "something is already on its way".
   *
   * **Synchronous, and it must not be true forever.** The queue pump asks it
   * under a lock and cannot await, and a gate with no clock behind it is a
   * wedged queue — so a runtime that implements this owes a bound and a way out,
   * which conformance checks by driving it false within the bound it declares.
   *
   * @param sessionId - The session whose queue head is waiting
   */
  isSegmentPending?(sessionId: string): boolean;

  /**
   * Subscribe to "a hold this runtime owned has been released, so whatever was
   * waiting on it may run now" (spec `warm-process-lifecycle` D1/D6).
   *
   * The companion to {@link isSegmentPending}, and the reason that gate can be
   * trusted. A gate answered from runtime state needs a way to say it has
   * dropped, or a queue held by it waits for some unrelated event to come along
   * and pump it — which, for a session sitting idle, may be never.
   *
   * Fired by the owed-delivery clock giving up on a report that never arrived,
   * and by the things that release a message held for background work
   * ({@link MessageOpts.dispatchHold}): the work ending, the agent's process
   * ending, and {@link switchWhenReady}. Every other reason a queue head waits
   * ends with a turn boundary the server already observes.
   *
   * Optional, and only a runtime that implements {@link isSegmentPending} owes
   * it. A throw from the listener must not reach the runtime's own loop.
   *
   * @param listener - Told which session's hold was released
   * @returns Unsubscribes the listener
   */
  onDispatchGateChange?(listener: (sessionId: string) => void): () => void;

  /**
   * Whether background work the agent launched — a helper, a Monitor, a
   * Workflow, a backgrounded MCP task or a shell — is still working in this
   * session (DOR-2681, widened to every task type by DOR-2717).
   *
   * A helper can be silent for as long as one of its steps takes — a background
   * helper running a twelve-minute build sends nothing for twelve minutes — and
   * that silence is not the turn stalling. The stall watchdog and the session
   * lock treat a `true` here the way they treat a turn parked on a person.
   *
   * **Synchronous, and it must not be true forever.** Both readers ask it from a
   * timer, and a hold with no bound turns a helper that never finishes into a
   * turn nobody can end — so a runtime that implements this owes a ceiling,
   * past which it answers `false` whatever the helper is doing.
   *
   * Optional: a runtime with no helpers omits it, which reads as "no".
   *
   * @param sessionId - The session being asked about, in any id it answers to
   */
  isHelperWorking?(sessionId: string): boolean;

  /**
   * The ids of the background tasks (helpers, shells) a session's process
   * still names as live after its turn ended. A turn's stream-end sweep
   * spares these instead of calling them lost, so a helper that outlives the
   * reply keeps its row (FB-18). The ids are the ones `subagent_update`
   * carries as `taskId`.
   *
   * Optional, and empty when the process ended with its turn: a runtime with
   * no process that outlives a turn omits it, and every child is swept.
   *
   * @param sessionId - The session being asked about, in any id it answers to
   */
  liveHelperIds?(sessionId: string): string[];

  /**
   * The person chose Switch now on a message held for background work (spec
   * `warm-process-lifecycle` D2a, DOR-2065): the next send may restart the
   * agent even though its work is still running, ending that work.
   *
   * Implementing this is also the runtime's promise to answer
   * {@link MessageOpts.dispatchHold} on every send. It fires
   * {@link onDispatchGateChange} so the held message is tried again at once.
   *
   * @param sessionId - The session, in any id it answers to
   * @returns False when no message on this session is being held, so there
   *   is nothing to switch for
   */
  switchWhenReady?(sessionId: string): boolean;

  /**
   * Ask for the program a session's next turn needs, before the turn is built.
   * With one free, it is held for the session until released; with none, the
   * caller keeps the message queued and is told when one comes free. The turn
   * is built after, so everything it runs with is read when it starts.
   *
   * Optional: a runtime with no limit on programs omits it, and its turns start
   * at once.
   *
   * @param sessionId - The session, in any id it answers to
   * @param ask - Who asks, until when, and what to do when a program is free
   */
  claimTurnSlot?(sessionId: string, ask: TurnSlotAsk): TurnSlotAnswer;

  /**
   * Whether the agent's process still holds work that can wake it after its
   * turn has ended: a helper, a background shell, a Monitor or another task, or
   * a report still owed (DOR-2717).
   *
   * Broader than {@link isHelperWorking} on purpose. That one asks whether a
   * silence is legitimate; this asks whether more is coming — whether a turn the
   * agent starts on its own ({@link onRuntimeTurn}) may follow the one that just
   * ended. A caller that started the ended turn reads it to decide whether to
   * keep listening for that later turn, so a `true` must mean such a turn is
   * genuinely possible, not merely that a process is alive.
   *
   * Optional: a runtime whose output only ever answers a dispatch omits it,
   * which reads as "no".
   *
   * @param sessionId - The session being asked about, in any id it answers to
   */
  holdsBackgroundWork?(sessionId: string): boolean;

  // --- Session queries (storage) ---

  /** List all sessions for a project directory. */
  listSessions(projectDir: string): Promise<Session[]>;

  /**
   * List sessions for a project directory AND report the stores that could not
   * be read, when a runtime reads from more than one store and can lose part of
   * its own history without failing.
   *
   * ADR-0310 already degrades per RUNTIME: a rejected `listSessions` becomes one
   * `warnings[]` entry and zero sessions. A runtime whose history is spread
   * across several stores needs the same honesty one level down — claude-code
   * reads one store per Claude account, and an account it cannot read must cost
   * that account's sessions, not the whole runtime's. Rejecting would throw away
   * the accounts that ARE readable; returning a short list silently would look
   * exactly like a complete one, which is the failure this reporting exists to
   * prevent (spec `claude-code-accounts` §6).
   *
   * Optional: a single-store runtime implements only `listSessions` and
   * aggregation treats it as "no partial failures possible". A runtime that
   * implements this method should treat `listSessions` as the same read with the
   * warnings dropped, so the two can never disagree about the sessions.
   *
   * @param projectDir - Working directory to list sessions for
   * @returns The merged sessions plus one warning per unreadable store
   */
  listSessionsWithWarnings?(
    projectDir: string
  ): Promise<{ sessions: Session[]; warnings: SessionListWarning[] }>;

  /** Get metadata for a single session, or null if not found. */
  getSession(projectDir: string, sessionId: string): Promise<Session | null>;

  /**
   * Read native session metadata by id without a caller-supplied directory.
   * Never creates a session.
   *
   * @param sessionId - The runtime's own session id.
   * @param options - `cwdHint` is a directory the caller believes the session
   *   ran in. A runtime may search it first; the answer must still be the
   *   directory the session records, never the hint itself.
   */
  findSession?(sessionId: string, options?: { cwdHint?: string }): Promise<Session | null>;

  /** Read the full message history for a session. */
  getMessageHistory(projectDir: string, sessionId: string): Promise<HistoryMessage[]>;

  /**
   * The authoritative current state of a session: completed messages, the
   * in-progress turn's events, status projection, pending interactions, and the
   * snapshot cursor (highest seq reflected). The adapter decides where messages
   * come from (Claude: loadHistory() from JSONL; stateless: the DorkOS EventLog).
   *
   * @param ctx - Session context (carries projectDir/cwd and resolved settings)
   * @param sessionId - Target session ID
   */
  getSessionSnapshot(ctx: SessionOpts, sessionId: string): Promise<SessionSnapshot>;

  /**
   * Normalized, monotonically-seq'd events for one session. The adapter maps its
   * native source (Claude: file-watch + the in-band SDK query; stub: its in-process
   * turn loop) into this stream. Pass sinceCursor to resume after a gap.
   *
   * Throws {@link StaleResumeCursorError} EAGERLY (at call time, before any
   * iteration) when `sinceCursor` cannot be served gap-free — it is ahead of
   * the session's current seq (seq space reset, e.g. server restart) or below
   * the adapter's replay floor (buffer trimmed past it). Callers MUST catch it
   * and fall back to the cold path (fresh snapshot, then subscribe from its
   * cursor) instead of resuming.
   *
   * @param ctx - Session context (carries projectDir/cwd and resolved settings)
   * @param sessionId - Target session ID
   * @param sinceCursor - Resume point; emit only events with `seq` greater than this
   * @param signal - Aborts the stream so a parked consumer terminates promptly
   *   (e.g. on client disconnect), letting the adapter run its cleanup. A bare
   *   `iterator.return()` cannot interrupt a generator parked on an un-settleable
   *   wait, so the abort is the deterministic teardown path.
   */
  subscribeSession(
    ctx: SessionOpts,
    sessionId: string,
    sinceCursor?: number,
    signal?: AbortSignal
  ): AsyncIterable<SessionEvent>;

  /**
   * Names the seq space {@link subscribeSession} would bind this session to
   * right now — the counter, not the position in it.
   *
   * A `seq` means nothing on its own. It is a position in ONE counter, and the
   * counter behind a session id can be replaced while a client is away, at which
   * point the client's number is still in range and still monotonic and points
   * at events it has never seen. A durable stream therefore stamps this
   * alongside the `seq` in every frame id, and honours a resume only when the
   * cursor names the same one. Return {@link UNOWNED_STREAM_GENERATION} when no
   * counter this process could renumber is behind the session.
   *
   * **Answer from the SAME resolution `subscribeSession` uses.** This is the
   * whole obligation, and the easy way to get it wrong: an adapter that resolves
   * a session id through an alias when it subscribes, but answers this off the
   * bare id, reports a counter that is not the one producing the events — and
   * the mismatch check it feeds silently passes everything (DOR-1704).
   *
   * Must not create anything: asking which counter serves a session is not a
   * reason to invent one. Pure and synchronous — a durable stream reads it in
   * the same tick as its `subscribeSession`, because a value read across an
   * `await` may name a counter that has already been replaced.
   *
   * @param ctx - Session context (carries projectDir/cwd and resolved settings)
   * @param sessionId - Target session ID
   */
  streamGeneration(ctx: SessionOpts, sessionId: string): string;

  /**
   * Discovery + liveness across ALL sessions the adapter can observe, including
   * externally-driven ones (Claude adapter watches ~/.claude/projects; future
   * adapters expose their own). Feeds the global status stream.
   *
   * @param ctx - Session context (carries projectDir/cwd and resolved settings)
   */
  subscribeSessionList(ctx: SessionOpts): AsyncIterable<SessionListEvent>;

  /** Read task items from a session transcript. */
  getSessionTasks(projectDir: string, sessionId: string): Promise<TaskItem[]>;

  /** Get the ETag for a session's transcript (for conditional HTTP responses). */
  getSessionETag(projectDir: string, sessionId: string): Promise<string | null>;

  /**
   * Return the JSONL-assigned message IDs for the last user and assistant
   * messages in a session. Used for client-server ID reconciliation.
   *
   * @param sessionId - Session to query
   * @returns ID pair or null if not available
   */
  getLastMessageIds(sessionId: string): Promise<{ user: string; assistant: string } | null>;

  /**
   * Which of this runtime's ACCOUNTS a turn on this session runs on — the
   * credential that would fail if the sign-in behind it were dead.
   *
   * ## What the string is, and what it is not
   *
   * An OPAQUE identity that is **CANONICAL FOR THE RUNTIME**: every session on
   * one account answers the same string, byte for byte, whichever route put that
   * session on it. Consumers compare it with `===` and never parse it, so the
   * adapter owns the normalizing — claude-code answers with the *resolved*
   * absolute Claude config directory a launch is pinned to (`~/.claude`,
   * `~/.claude2`, …), and a future runtime may answer with an email, a workspace
   * id, or anything else it can tell its own credentials apart by. Nothing
   * outside the adapter may assume a shape.
   *
   * **Cross-session equality is the contract, not just per-session stability.**
   * The consumer's two edges are different sessions: one turn discovers a dead
   * credential, and a LATER turn — on some other session — is what proves it
   * works again. An account whose spelling varies by how a session was started
   * therefore reads as two accounts, and a condition raised under one spelling
   * can never be resolved by the other. A runtime whose identity source is
   * caller-spelled (a path from config, a directory a person typed) must
   * normalize it here rather than hand the variation on.
   *
   * It is NOT the working directory ({@link getSessionCwd}) and NOT a
   * credential — it names WHICH sign-in a turn used, never the secret itself,
   * so it is safe in a log line.
   *
   * ## Absence is the neutral answer, always
   *
   * Optional, and a runtime with exactly one set of credentials — codex and
   * opencode each have one home directory — omits it entirely. `undefined` from
   * a runtime that DOES implement it means "this session's account is not known
   * here", which is the honest answer before a session's first launch has
   * resolved one.
   *
   * Both spellings of absence mean the same thing to every consumer: *do not
   * distinguish*. The sign-in watch (`services/telemetry/runtime-signin-watch.ts`)
   * is the consumer this exists for, and it degrades by falling back to
   * per-runtime behavior — never by refusing to notice a dead credential.
   *
   * MUST answer synchronously and MUST NEVER throw, for any id (unknown,
   * malformed, or otherwise), exactly as {@link getSessionCwd} must: the caller
   * is an observer wrapped around somebody else's turn, and an observer may
   * never be the thing that fails it.
   *
   * @param sessionId - Session to report on; either id a caller might hold
   * @returns The account this session's turns run on, or `undefined` when this
   *   runtime cannot name one
   */
  getSessionAccount?(sessionId: string): string | undefined;

  /**
   * How full this session's context window was at its last recorded turn, read
   * from the runtime's OWN record (ADR-0310), for a session opened with no
   * stored reading (spec `claude-account-fleet` §6 U). DorkOS stores what this
   * returns, so it is asked at most once per session.
   *
   * Optional: a runtime that cannot answer without a turn (OpenCode) omits it.
   * `null` means no reading. Must be bounded (a tail read, never a whole
   * transcript) and must never throw.
   *
   * @param sessionId - Session to read; either id a caller might hold
   * @param cwd - The session's working directory, when known
   * @returns Tokens in the window and the model's window size (`0` when the
   *   record does not say), or `null`
   */
  readContextUsage?(
    sessionId: string,
    cwd: string | undefined
  ): Promise<{ contextTokens: number; contextMaxTokens: number } | null>;

  /**
   * Read new content from a session transcript starting at a byte offset.
   *
   * @param projectDir - Project directory for transcript lookup
   * @param sessionId - Target session ID
   * @param offset - Byte offset to start reading from
   * @returns New content and the updated byte offset
   */
  readFromOffset(
    projectDir: string,
    sessionId: string,
    offset: number
  ): Promise<{ content: string; newOffset: number }>;

  // --- Session locking ---

  /**
   * Attempt to acquire an exclusive write lock for a session.
   *
   * @param sessionId - Session to lock
   * @param clientId - Identifying string for the lock holder
   * @param res - The holder; the lock is released when it closes, whatever carries it
   * @param token - Optional per-acquisition identity. When threaded into
   *   {@link releaseLock}, release is token-matched so a stale releaser from a
   *   superseded same-client turn cannot drop a newer lock.
   * @returns true if the lock was acquired, false if already held by another client
   */
  acquireLock(sessionId: string, clientId: string, res: LockHolder, token?: symbol): boolean;

  /**
   * Take a session for a turn the AGENT started, under the reserved
   * `runtime:<sessionKey>` holder (spec `warm-process-lifecycle` D6).
   *
   * The only way that holder is ever minted: {@link acquireLock} refuses the
   * `runtime:` prefix to every caller, so a lock reading it was taken here.
   * Whoever reads a lock's holder is entitled to believe what it says — it
   * decides whether a person's queued message waits and whether a room trigger
   * parks — and a name anyone could spell would be worth nothing.
   *
   * Optional, and only a runtime that can produce an agent-initiated turn
   * ({@link onRuntimeTurn}) needs it. In every other respect it is an ordinary
   * lock: the same TTL measured from the holder's own liveness, the same
   * token-matched release through {@link releaseLock}, and the same refusal
   * while somebody else holds it live.
   *
   * @param sessionKey - The session being taken, resolved as any other holder
   *   resolves it
   * @param res - The turn's lifecycle, which vouches for its own liveness
   * @param token - Per-acquisition identity, threaded into {@link releaseLock}
   * @returns True when the lock was taken
   */
  acquireRuntimeLock?(sessionKey: string, res: LockHolder, token?: symbol): boolean;

  /**
   * Release the lock held by a specific client. No-op if not locked by that
   * client, or — when `token` is supplied — if it does not match the current
   * lock's token.
   */
  releaseLock(sessionId: string, clientId: string, token?: symbol): void;

  /**
   * Check whether a session is currently locked.
   *
   * @param sessionId - Session to check
   * @param clientId - If provided, returns true only if locked by a different client
   */
  isLocked(sessionId: string, clientId?: string): boolean;

  /** Get lock metadata, or null if the session is not locked. */
  getLockInfo(sessionId: string): { clientId: string; acquiredAt: number } | null;

  // --- Capabilities ---

  /** Return available models for this runtime. */
  getSupportedModels(sessionId?: string): Promise<ModelOption[]>;

  /** Return available subagents reported by the SDK. */
  getSupportedSubagents(): Promise<SubagentInfo[]>;

  /** Return static capability flags for this runtime. */
  getCapabilities(): RuntimeCapabilities;

  /** Credits request format for a frozen conversation, or the current configuration. */
  getCreditsProtocol?(sessionId?: string): RuntimeCreditsProtocol | undefined;

  /** Check whether this runtime's external dependencies are satisfied. */
  checkDependencies(): Promise<DependencyCheck[]>;

  /**
   * The currently connected provider id for a runtime whose auth is
   * provider-agnostic (OpenCode reads `runtimes.opencode.provider`). Surfaced on
   * `GET /api/system/requirements` so the client can label a "Change power
   * source" affordance with the current source. Returns `null` when no DorkOS
   * provider is set (e.g. the runtime was authenticated outside DorkOS). Runtimes
   * with no provider concept omit this method entirely.
   */
  getConnectedProvider?(): string | null;

  // --- Commands ---

  /**
   * Return the command registry for this runtime.
   * @param forceRefresh - If true, bypass the cache and re-scan
   * @param cwd - Optional working directory for per-directory command resolution
   * @param agentPath - The session's recorded agent: outside its home, its skills join (DOR-5250)
   */
  getCommands(forceRefresh?: boolean, cwd?: string, agentPath?: string): Promise<CommandRegistry>;

  // --- Lifecycle ---

  /** Evict sessions that have exceeded their idle timeout. */
  checkSessionHealth(): void;

  /**
   * Return the backend-internal session ID for a given DorkOS session ID.
   * For Claude Code this is the SDK session ID used in JSONL filenames.
   */
  getInternalSessionId(sessionId: string): string | undefined;

  // --- Conventions (optional) ---

  /**
   * Apply personality and safety convention content to an agent session.
   * Called by the server before session start. Each runtime implements
   * its own injection mechanism.
   *
   * @param persona - Rendered SOUL.md content (traits + custom prose), or null if disabled
   * @param safetyBoundaries - NOPE.md content, or null if disabled
   * @param agentPath - Absolute path to the agent's working directory
   */
  applyConventions?(
    persona: string | null,
    safetyBoundaries: string | null,
    agentPath: string
  ): Promise<void>;

  // --- Tool server (optional) ---

  /** Return the MCP tool server config, if this runtime supports it. */
  getToolServerConfig?(): Record<string, unknown>;

  /** Register a factory that produces a fresh MCP tool server per query. */
  setMcpServerFactory?(factory: () => Record<string, unknown>): void;

  /**
   * Return last-known MCP server status for a project path, or null if not yet available.
   *
   * Implement this to surface live connectivity status (connected/failed/pending) in the UI.
   * The default fallback is `.mcp.json` config-only parsing (no connectivity data).
   *
   * @param cwd - Absolute project directory path
   */
  getMcpStatus?(cwd: string): import('./transport.js').McpServerEntry[] | null;

  /**
   * Return the resolved connection config for one MCP server, or null if the
   * runtime has not captured it (no message sent yet, unknown server, or a
   * transport this host cannot independently reconnect — e.g. claude.ai proxy).
   *
   * This exposes the runtime's already-resolved MCP connection details so the
   * DorkOS server can open its own short-lived MCP client to read `ui://` App
   * resources (MCP Apps / SEP-1865; ADR `260708-141143`). The returned config is
   * **server-only** and never travels to the browser client — it carries stdio
   * command/env. Runtime-neutral (no SDK types) so consumers stay SDK-agnostic.
   *
   * @param cwd - Absolute project directory path (same key as `getMcpStatus`).
   * @param serverName - MCP server name as configured.
   */
  getMcpServerConfig?(cwd: string, serverName: string): McpAppServerConnection | null;

  /**
   * Reload plugins from disk for a given session and return refreshed status.
   *
   * Requires a Query object from a prior SDK session. Returns null if no query is available
   * (e.g. no message has been sent yet in this session).
   *
   * @param sessionId - Session with an existing SDK query
   */
  reloadPlugins?(sessionId: string): Promise<ReloadPluginsResult | null>;

  /**
   * Whether a session in this directory is KNOWN to carry the DorkOS room tools
   * — `post_to_room` and its three siblings.
   *
   * **It decides nothing, and that is the whole of it since DOR-2099.** A room
   * turn now speaks only by calling the tool, so there is no second delivery for
   * a `false` answer to select: the turn runs either way, and a turn that ends
   * with no post and no reaction is silence, which the room reports with the
   * ordinary `agent_declined` notice. What this buys is a WARNING — the room
   * logs one line naming the session that was about to take a turn with no
   * posting verb — so an operator whose agent went quiet can find the wiring gap
   * instead of guessing at the model's judgment.
   *
   * **It is still a positive claim, and "we do not know" answers `false`.**
   * Optional for the same reason: a runtime that has not thought about the
   * question is not asserting anything. Since the answer only steers a log line,
   * a wrong one now costs a diagnostic rather than an answer.
   *
   * @param session.cwd - The session's working directory: the agent's own
   *   directory, or — in a room with files — its worktree there. The two
   *   production runtimes that answer this key on it, because MCP configuration
   *   is per directory.
   * @param session.sessionId - The session about to take the turn, for a runtime
   *   whose answer is per session rather than per directory.
   * @param session.agentPath - The agent the room turn is for, when a room asks.
   *   A runtime that resolves identity from it (DOR-2091) must apply the SAME
   *   cross-check here that its turn applies, or the answer describes a
   *   different turn.
   * @returns `true` only when the tools are known to be reachable from a turn on
   *   that session right now.
   */
  carriesRoomTools?(session: {
    cwd: string;
    sessionId: string;
    agentPath?: string;
  }): Promise<boolean>;

  // --- Dependency injection (optional) ---

  /** Inject an agent registry for peer-agent context and agent manifest resolution. */
  setMeshCore?(meshCore: AgentRegistryPort): void;

  /**
   * Inject the resolver for an agent's managed MCP servers, so a runtime that
   * declares `supportsManagedMcpServers` can fold them into each session
   * (spec `mcp-server-management`). Claude-code uses its own MCP factory seam
   * instead and does not implement this; Codex does (DOR-892).
   */
  setManagedMcpServers?(resolver: ManagedMcpServerResolver): void;

  /** Inject a relay instance for Relay-aware context building. */
  setRelay?(relay: RelayPort): void;

  /** Inject the core session-settings store for durable hydrate/write-through. */
  setSessionSettings?(port: SessionSettingsPort): void;
}

/**
 * What "Stop all background work" did for a chat (DOR-3844). Plain data, so
 * it crosses the computer face as it is.
 *
 * - `none`: nothing was running in the background.
 * - `ended`: everything DorkOS could see was stopped.
 * - `may-remain`: DorkOS asked, but some of it may still be running (a stop
 *   it could not confirm, or leftovers it could not attribute).
 * - `unsupported`: this chat's runtime cannot say what it runs in the background.
 */
export type BackgroundStopAnswer = 'none' | 'ended' | 'may-remain' | 'unsupported';

/**
 * Why DorkOS ended a chat's sessions through {@link AgentRuntime.endSessionsWhere}
 * (DOR-3844): an agent's pause, or this computer unlinking from DorkOS
 * credits. Plain data; it names the ending the chat's saved line gives.
 */
export type SessionEndReason = 'pause' | 'credits';

/**
 * One ending DorkOS chose for a chat's background work (DOR-3844), as a
 * runtime reports it: the four-hour ceiling, a slot reclaim, a pause or a
 * credits unlink. Plain data; the chat keeps a line from it and its next turn
 * is told.
 */
export interface BackgroundEnding {
  /** The chat, in any id it is known by. */
  sessionId: string;
  /** Why DorkOS ended it. */
  reason: 'ceiling' | 'reclaim' | SessionEndReason;
  /** How many background jobs were running when it ended. */
  jobs: number;
  /**
   * `pending` when reported before the work is closed, so the fact outlives a
   * restart (it reads as `may-remain` until settled); then `ended` when DorkOS
   * saw it all stop, or `may-remain` when it could not confirm that, so the
   * words never say "stopped".
   */
  outcome: 'pending' | 'ended' | 'may-remain';
  /** When DorkOS decided to end it, as epoch ms; part of the saved line's key. */
  at: number;
}
