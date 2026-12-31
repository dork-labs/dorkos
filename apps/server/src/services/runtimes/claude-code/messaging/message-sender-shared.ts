/**
 * The vocabulary and small helpers the two claude-code dispatch paths share:
 * the resume-per-message sender (`message-sender.ts`) and the persistent pump's
 * launch resolution (`launch-resolver.ts`).
 *
 * Split out for one reason only — the resolver is called BY the sender, so
 * anything the resolver needs cannot live in the sender without a cycle. The
 * sender re-exports every name here, so no existing import site moved.
 *
 * @module services/runtimes/claude-code/messaging/message-sender-shared
 */
import type {
  HookCallbackMatcher,
  McpServerConfig,
  McpServerStatus,
  Options,
  SDKMessageOrigin,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentRegistryPort,
  McpAppServerConnection,
  MessageOpts,
} from '@dorkos/shared/agent-runtime';
import type { McpServerEntry } from '@dorkos/shared/transport';
import type { EffortLevel, StreamEvent } from '@dorkos/shared/types';
import { editToolFilePath, isEditFamilyTool } from '@dorkos/shared/diff-tools';
import path from 'node:path';
import type { ToolNameTest } from '../../shared/policy/turn-tools-held.js';
import { logger } from '../../../../lib/logger.js';
import { editBaselineStore } from '../../../diff/index.js';
import type { HomeResolution, RelayConnectionsSource } from '@dorkos/shared/agent-facts';
import type { SessionAttachmentStore } from '../../../session/attachments/index.js';
import type { ClaudeToolLaunchSettings } from '../tool-turn/live-tool-turn.js';
import type { ClaudeModelAttempt } from '../sdk/first-model-response.js';
import type { AgentSession } from '../agent-types.js';
import type { LaunchParams } from '../sessions/launch-fingerprint.js';
import type { ClaudeAgentSdkPlugin } from './plugin-activation.js';
import type { ModelThinkingCapability } from './thinking-config.js';
import type { ModelOption } from '@dorkos/shared/types';

/** Lightweight projection of the SDK's SlashCommand type — avoids leaking SDK types. */
export interface SdkCommandEntry {
  name: string;
  description: string;
  argumentHint: string;
  /**
   * Alternate names that resolve to this command (SDK `SlashCommand.aliases`,
   * e.g. `/cost` and `/stats` both resolve to `/usage`). Propagated to
   * `CommandEntry` so the palette can fuzzy-match aliases (DOR-108).
   */
  aliases?: string[];
}

/**
 * A model entry as the SDK reports it from `supportedModels()`.
 *
 * This shape is the narrow waist between the SDK and the model cache: every
 * capability field `mapSdkModelToModelOption` persists must be carried here,
 * because a field dropped at this seam is a capability silently lost
 * everywhere downstream. That is not hypothetical — a five-field pick at the
 * `supportedModels()` call site dropped `supportsAdaptiveThinking`, so
 * `resolveThinkingOptions` never engaged summarized thinking display and
 * every Opus 4.8 session streamed empty thinking blocks (alongside starved
 * `supportsAutoMode`/`supportsFastMode`). Pass the SDK's objects through
 * whole; never re-pick them.
 */
export interface SdkReportedModel {
  value: string;
  /**
   * The canonical wire id this row's `value` resolves to — `sonnet` →
   * `claude-sonnet-5` (SDK 0.3.224, `ModelInfo.resolvedModel`). Absent on rows
   * that are already a wire id, and on older SDKs. It is what lets a session
   * that persisted an explicit wire id find the alias row carrying that model's
   * capabilities; see {@link RuntimeCache.getCachedModel}.
   */
  resolvedModel?: string;
  displayName: string;
  description: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: EffortLevel[];
  supportsAdaptiveThinking?: boolean;
  supportsFastMode?: boolean;
  supportsAutoMode?: boolean;
}

/** What a turn's launch tells the tool server factory about THIS turn. */
export interface McpServerLaunch {
  /**
   * MCP tool names this agent should not be shown, because their permission
   * resolves to Blocked (spec `agent-permissions` D15). Enforcement never waits
   * on this list: the gate refuses a Blocked call whatever the list says.
   */
  hiddenToolNames?: ToolNameTest;
  /**
   * Whose identity the session's in-process tools act as, resolved once by the
   * launch (DOR-2091): the session's own directory, or the agent a room working
   * copy was handed to — and refused when neither can be tied to the agent the
   * turn is for. The SAME anchor feeds the approval gate, so the gate and the
   * caller the tool runs as cannot disagree.
   */
  identity?: HomeResolution;
  /**
   * Whether the in-session server carries the five connector tools (DOR-2685).
   * Decided from facts that hold for the whole session — the runtime has the
   * connector boundary and the session's agent is registered — never from the
   * per-turn connector context, so a process warmed for a staged note lists
   * the same tools as the turn that follows it. The turn context is still read
   * per call to resolve who is calling.
   */
  connectorTools?: boolean;
  /**
   * Leave out the MCP servers the agent's own file declares: it changed since
   * a person last allowed it, and a card is asking (DOR-3068). DorkOS's own
   * tool server is still passed.
   */
  withholdAgentServers?: boolean;
}

/** Builds the per-query MCP server configs for one session's turn. */
export type McpServerFactory = (
  session: AgentSession,
  sessionId: string,
  launch?: McpServerLaunch
) => Record<string, McpServerConfig>;

/** Options bundle for executeSdkQuery, grouping runtime dependencies. */
export interface MessageSenderOpts {
  /** Logical owner selected before this send's asynchronous setup. */
  toolTurnOwner?: AgentSession['connectorTurn'];
  /** Exact injected server owner; absence is unknown, never ordinary authority. */
  requiredLaunches?: import('./launch/required-launch.js').RequiredLaunchOwner;
  cwd: string;
  sessionCwd?: string;
  claudeCliPath?: string;
  /**
   * Where images a turn's tools hand back are stored, or absent when the
   * composition root wired none.
   *
   * Carried here rather than reached for globally because BOTH dispatch paths
   * read it — `message-sender.ts` on the resume-per-message path and
   * `sessions/pump-turn-stream.ts` on the persistent pump — and one options
   * bundle is what keeps them from disagreeing. Absent, the runtime declares
   * `mediaOutput: 'none'` and says so once per image rather than dropping one
   * quietly (`media-capture.ts`).
   */
  attachments?: SessionAttachmentStore;
  meshCore?: AgentRegistryPort | null;
  bindingRouter?: RelayConnectionsSource['sessions'];
  bindingStore?: RelayConnectionsSource['bindings'];
  adapterManager?: RelayConnectionsSource['adapters'];
  mcpServerFactory?: McpServerFactory | null;
  /** Handed to the tool server factory as {@link McpServerLaunch.connectorTools}. */
  connectorTools?: boolean;
  onModelsReceived?: (models: SdkReportedModel[]) => void;
  onMcpStatusReceived?: (servers: McpServerEntry[]) => void;
  /**
   * Server-only companion to {@link onMcpStatusReceived}: the resolved
   * connection config (stdio command/env or http/sse url) for each MCP server,
   * captured so the DorkOS server can open its own short-lived client to read
   * MCP App `ui://` resources (ADR `260708-141143`). Never mapped into the
   * client-facing `McpServerEntry`. Servers whose transport cannot be
   * independently reconnected (e.g. claude.ai proxy) are omitted.
   */
  onMcpServerConfigsReceived?: (
    configs: Array<{ name: string; connection: McpAppServerConnection }>
  ) => void;
  onCommandsReceived?: (commands: SdkCommandEntry[]) => void;
  /**
   * Replace the cached command list when the SDK pushes a mid-session
   * `commands_changed` message (e.g. after a plugin reload). Unlike
   * `onCommandsReceived` (first-population only), this fires every time and
   * REPLACES the cache wholesale, per SDK guidance (DOR-108).
   */
  onCommandsChanged?: (commands: SdkCommandEntry[]) => void;
  onSubagentsReceived?: (
    agents: Array<{ name: string; description: string; model?: string }>
  ) => void;
  /**
   * Report that the SDK bound this session to a NEW canonical id mid-turn. The
   * session store owns every lookup keyed by that id (its reverse index and the
   * durable settings row), so the sender only announces the change.
   *
   * Awaited BEFORE the event that carries the new id out of the server, which is
   * the ordering the whole thing rests on: `trigger-turn` re-keys the projector
   * on any event it sees, and that announcement is how the app learns the id
   * it will POST its next message under. Handing that id out before the row has
   * moved is what made the session's own next message look like a brand-new one
   * (DOR-493, DOR-838). Optional settings failures keep the legacy warning.
   * A required identity failure withholds this announcement and fails the turn.
   */
  onSdkSessionRebind: (previousSdkSessionId: string, nextSdkSessionId: string) => Promise<void>;
  /**
   * Thinking capability of the session's selected model, resolved from the model
   * cache at send time. Drives whether we attach an adaptive `thinking` config (see
   * `resolveThinkingOptions`). Undefined when the model is unset or not yet cached —
   * treated as "unknown", falling back to SDK defaults.
   */
  modelThinkingCapability?: ModelThinkingCapability;
  /**
   * Whether the session's selected model supports auto permission mode. `true`/`false`
   * when the model is known, `undefined` when unknown (cold cache / unrecognized model).
   * Drives the auto→default coercion guard (see `resolveEffectivePermissionMode`).
   */
  modelSupportsAutoMode?: boolean;
  /**
   * The runtime's own catalog row for a model value (an alias such as `sonnet`,
   * or a wire id; `undefined` reads the `default` alias), or `undefined` when
   * the catalog does not know it. Read when DorkOS credits run another model
   * than the session names (DOR-2636), so the swap is judged on the id an
   * alias expands to, named by display name, and launched with the capability
   * (thinking, effort, auto mode, fast mode) of the model that will really run.
   */
  lookupModel?: (value: string | undefined) => ModelOption | undefined;
  /** Capture an ordinary saved choice before the credits catalog is requested. */
  creditsChoice?: (attempt?: ClaudeModelAttempt) => {
    check?: () => void;
    remember(model: string): Promise<void>;
  };
  /** Saved-model attempt owned by this send, when proof can be captured. */
  modelAttempt?: ClaudeModelAttempt | undefined;
  /**
   * Pre-resolved marketplace plugin entries for the Claude Agent SDK
   * `options.plugins` field (marketplace-05, ADR-0239). Populated by the
   * runtime before calling `executeSdkQuery` so this module never touches
   * the filesystem itself — the indirection keeps message-sender's test
   * mocks simple and preserves fake-timer semantics.
   */
  plugins?: ClaudeAgentSdkPlugin[];
  /**
   * Resolve the known slash commands for this session's project (merged SDK +
   * filesystem registry, as `/name` strings). Returns `null` when the SDK
   * command cache is cold (no query has run for this cwd yet) — built-ins are
   * unknowable then, so command-shaped content is passed through unverified
   * and the CLI handles unknown names itself. Called lazily, only when the
   * message is shaped like a command (DOR-107).
   */
  getKnownCommands?: () => Promise<string[] | null>;
}

/**
 * Matches content shaped like a slash-command invocation: `/name` or `/ns:name`
 * at the very start, followed by whitespace or end-of-input. Multi-segment paths
 * (`/etc/hosts`) intentionally fail the lookahead and are treated as plain text.
 */
const SLASH_COMMAND_RE = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)*)(?=\s|$)/;

/**
 * Extract the slash-command name (without the leading `/`) from message content,
 * or null when the content is not shaped like a command invocation.
 *
 * @param content - Raw user message text.
 */
export function detectSlashCommandName(content: string): string | null {
  const match = SLASH_COMMAND_RE.exec(content.trimStart());
  return match ? match[1] : null;
}

/**
 * Build the pre-tool preflight that snapshots a file's pre-edit bytes for the
 * diff base (DOR-212). Wired at BOTH pre-tool seams so it fires before the SDK
 * applies an edit-family tool in every mode:
 *
 * - the SDK `PreToolUse` hook — fires for every tool use INCLUDING under
 *   `bypassPermissions` (which skips `canUseTool` entirely) and for subagent
 *   (Task) tool use;
 * - the `canUseTool` gate — belt-and-suspenders for the interactive modes.
 *
 * First-touch-wins makes the double capture harmless (the second call is a
 * no-op); a capture failure never blocks the tool. If the direct disk snapshot
 * can't be taken (a transient read error), it falls back to reconstructing the
 * pre-image from the tool input (§Q1 Fallback A).
 *
 * @internal Exported for testing only.
 * @param sessionId - The DorkOS session the edit belongs to.
 * @param cwd - The session's working directory (for resolving relative paths).
 */
export function createEditBaselineCapture(
  sessionId: string,
  cwd: string
): (toolName: string, input: Record<string, unknown>) => Promise<void> {
  return async (toolName, input) => {
    if (!isEditFamilyTool(toolName)) return;
    const filePath = editToolFilePath(input);
    if (!filePath) return;
    const abs = path.isAbsolute(filePath) ? filePath : path.join(cwd, filePath);
    try {
      const captured = await editBaselineStore.captureFromDisk(sessionId, abs);
      if (!captured) {
        await editBaselineStore.captureFromToolInput(sessionId, abs, toolName, input);
      }
    } catch (err) {
      logger.debug('[sendMessage] diff baseline capture failed', { session: sessionId, err });
    }
  };
}

/**
 * The `PreToolUse` registration that captures an edit's baseline before the tool runs, in every
 * mode (DOR-212): `canUseTool` is skipped under `bypassPermissions`, hooks are not. It never
 * blocks or changes the tool (`continue: true`).
 *
 * @param capture - The launch's {@link createEditBaselineCapture}.
 */
export function editBaselineMatcher(
  capture: (toolName: string, input: Record<string, unknown>) => Promise<void>
): HookCallbackMatcher {
  return {
    matcher: 'Edit|Write|MultiEdit|NotebookEdit',
    hooks: [
      async (hookInput) => {
        if (hookInput.hook_event_name === 'PreToolUse') {
          await capture(
            hookInput.tool_name,
            (hookInput.tool_input ?? {}) as Record<string, unknown>
          );
        }
        return { continue: true };
      },
    ],
  };
}

/**
 * Map a resolved SDK MCP server config to the runtime-neutral connection the
 * DorkOS server uses to read MCP App `ui://` resources (ADR 260708-141143).
 * Returns null when config is absent or the transport cannot be independently
 * reconnected (claude.ai proxy).
 *
 * @param config - The `config` field from an SDK `McpServerStatus`.
 * @internal Exported for testing only.
 */
export function toMcpAppConnection(
  config: McpServerStatus['config']
): McpAppServerConnection | null {
  if (!config) return null;
  // stdio is the default when `type` is omitted (McpStdioServerConfig).
  if ((config.type ?? 'stdio') === 'stdio' && 'command' in config) {
    return { transport: 'stdio', command: config.command, args: config.args, env: config.env };
  }
  if (config.type === 'http' && 'url' in config) {
    return { transport: 'http', url: config.url, headers: config.headers };
  }
  if (config.type === 'sse' && 'url' in config) {
    return { transport: 'sse', url: config.url, headers: config.headers };
  }
  return null;
}

// What one launch resolution hands its caller, and the two small steps around
// it. They live here, not in `launch-resolver.ts`, to keep that file under the
// line limit; `launch-resolver.ts` re-exports all three, so no import site moved.

/** What one launch resolution produced, for the caller to boot or compare with. */
export interface ResolvedLaunch {
  /** Choice and effective mode at the point the launch options were set. */
  toolTurnSettings?: ClaudeToolLaunchSettings;
  /** Exactly the options to hand `query({ options })`. */
  sdkOptions: Options;
  /**
   * The user message with the additional-context bag prepended, or the bare
   * trimmed command on a slash-command turn. Never the raw `content` field —
   * ADR-0273 keeps the person's own words unmutated.
   */
  enrichedContent: string;
  /** The SDK `origin` for words that did not come from the owner typing (`launch/message-origin.ts`). */
  origin?: SDKMessageOrigin;
  /**
   * The mesh agent this launch acts as, for `last_seen` stamping — the agent a
   * room worktree belongs to when the turn stands in one (DOR-2091).
   */
  meshAgentId: string | undefined;
  /**
   * Events the caller must yield BEFORE the turn's own, in this order. Only the
   * auto-permission-mode downgrade notice lands here today.
   */
  statusEvents: StreamEvent[];
  /**
   * A credits swap this launch made (DOR-2636), owed a save once its notice is
   * delivered: {@link deliverStatusEvents} runs `commit` after yielding the
   * status events (the notice among them, unless this session was already told
   * about this model). Absent when no model was swapped.
   */
  substitution?: { commit: () => Promise<void> };
  /** Recheck the direct credential and saved selection before sending, then the link on reply. */
  credits?: { check(): void; checkCredential(): void; checkRetry(): void; linked(): boolean };
  /**
   * What this launch is pinned to, in the shape `captureLaunchFingerprint`
   * takes. Resolved even on the turn path, where nothing reads it: computing it
   * conditionally would mean the pump's fingerprint came from a code path the
   * turn path never exercises.
   */
  launch: LaunchParams;
}

/**
 * The working directory this turn runs in.
 *
 * The one resolution, for both the boundary gate and the launcher — hand the
 * SAME value to each. Resolved twice by two routes, the gate answers about one
 * directory while the process runs in another, which is a check that only looks
 * like one (`dispatch-boundary.ts`).
 *
 * Empty strings fall through rather than winning, because a stale relay binding
 * supplies one and it names no directory at all.
 *
 * @param opts - The runtime's own defaults (`sessionCwd` then `cwd`)
 * @param messageOpts - The caller's per-message override, if any
 */
export function resolveEffectiveCwd(opts: MessageSenderOpts, messageOpts?: MessageOpts): string {
  return messageOpts?.cwd || opts.sessionCwd || opts.cwd;
}

/**
 * Yield a launch's status events, then take the save a credits swap owes
 * (DOR-2636): the swapped model becomes the session's own and the swap is
 * marked told only AFTER its `model_substituted` notice has gone out on the
 * stream, which records it durably. So no path can save a swap without
 * recording it: one that never delivers the events never saves either.
 *
 * @param resolved - What `resolveLaunch` answered.
 */
export async function* deliverStatusEvents(
  resolved: Pick<ResolvedLaunch, 'statusEvents' | 'substitution' | 'credits'>
): AsyncGenerator<StreamEvent> {
  for (const event of resolved.statusEvents) {
    resolved.credits?.check();
    yield event;
  }
  resolved.credits?.check();
  await resolved.substitution?.commit();
}
