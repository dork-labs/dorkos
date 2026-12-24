/**
 * Adapter instance creation and plugin loading.
 *
 * Extracted from adapter-manager.ts to keep file sizes manageable.
 * Provides factory functions for creating adapter instances from config.
 *
 * @module services/relay/adapter-factory
 */
import { createTurnDeskCheck } from '../core/agent-identity/turn-desk-check.js';
import { sessionAgentById } from '../core/agent-identity/session-agent.js';
import { resolveSessionCwd } from '../workspace/resolve-session-cwd.js';
import { dirname } from 'node:path';
import type {
  RelayAdapter,
  AdapterConfig,
  TelegramAdapterConfig,
  WebhookAdapterConfig,
  SlackAdapterConfig,
  AdapterStatus,
  AdapterRegistry,
  DeliveryResult,
} from '@dorkos/relay';
import {
  TelegramAdapter,
  WebhookAdapter,
  SlackAdapter,
  ClaudeCodeAdapter,
  loadAdapters,
} from '@dorkos/relay';
import type {
  AgentRuntimeLike,
  ApprovalAuthorizer,
  TraceStoreLike,
  TasksStoreLike,
  AgentSessionStoreLike,
  RefusedAskReporter,
} from '@dorkos/relay';
import type { AdapterManifest, CatalogEntry } from '@dorkos/shared/relay-schemas';
import { maskSensitiveFields } from './adapter-config.js';
import type { CredentialStore } from '../core/credential-provider.js';
import {
  approvedNow,
  confirmationSummary,
  readApprovalRecord,
  unapprovedReferences,
  type ApprovedReferences,
  type ConfirmationSummary,
} from './adapter-secrets.js';
import { logger, createTaggedLogger } from '../../lib/logger.js';
import { runtimeRegistry } from '../core/runtime-registry.js';
import { relayTurnOrigin } from '../session/origin/turn-origin.js';
import { AdapterError } from './adapter-error.js';
import { env } from '../../env.js';
import { createTurnExecutionSettingsResolver } from './turn-execution-settings.js';
import { launchFacts } from '../core/computer-reads/computer-reads.js';
import {
  portBackedRuntimes,
  registeredAgentIdOf,
  relayTaskRunWords,
  relayTurnPort,
  RelayTurnNotes,
  type RelayHeldRuntime,
} from './relay-turns/port-runtime.js';

/** Dependencies for constructing runtime adapters. */
export interface AdapterFactoryDeps {
  /**
   * Runtime-type → agent-runtime map. The factory picks the correct
   * runtime when constructing a runtime-specific adapter (e.g., the
   * ClaudeCodeAdapter receives its default entry). Throws {@link AdapterError}
   * `NO_AGENT_RUNTIMES` when the map is empty.
   */
  agentRuntimes: Map<string, RelayHeldRuntime>;
  traceStore: TraceStoreLike;
  taskStore?: TasksStoreLike;
  /**
   * Where a relay-dispatched scheduled run reports a tool it was refused
   * because nobody was there to approve it (DOR-1580). Without it the refusal
   * still reaches the run's own summary, just not the activity feed.
   */
  onRefusedAsk?: RefusedAskReporter;
  /** Optional persistent store for agent key → SDK session UUID mappings. */
  agentSessionStore?: AgentSessionStoreLike;
  /**
   * Whether a click on a chat platform may authorize one session's tool call
   * (spec `ask-entitlement` §5.3). Required so a caller cannot forget it — the
   * same posture-as-data argument `UpgradeRoute.credential` makes.
   */
  approvalAuthorizer: ApprovalAuthorizer;
}

/**
 * How long a relay turn's caller keeps hearing the agent's later turns
 * (DOR-2717): the relay's default dispatch-inbox lifetime, past which the
 * inbox a late result would go to has been swept for inactivity.
 */
const LATE_RESULT_WINDOW_MS = 30 * 60 * 1000;

/**
 * The runtime the built-in adapter falls back to for a message that NAMES none.
 *
 * A legacy three-token `relay.agent.<sessionId>` subject and a task dispatch
 * with no `runtime` field both arrive without one, and something has to run
 * them. Three tiers, narrowing to the honest answer:
 *
 * 1. `claude-code` — the adapter config entry's own id and the runtime it was
 *    born driving, so on any ordinary install this is it.
 * 2. The registry's default type — the answer on a build where claude-code is
 *    not registered at all. A test-mode server is exactly that, and the old
 *    hardcoded lookup left its built-in adapter refusing to start: the map is
 *    keyed `test-mode` there and nothing ever asked for it, so the relay came
 *    up silent with one warn line.
 * 3. The map's first entry — last resort, so a degraded build with some other
 *    single runtime still answers rather than going quiet.
 *
 * @param agentRuntimes - Runtime-type → runtime map held by the AdapterManager.
 * @param adapterId - The adapter being built, for the error message.
 * @throws {AdapterError} `NO_AGENT_RUNTIMES` when the map holds no runtimes at
 *   all. Its own code rather than a runtime-not-registered error: an empty map
 *   names no runtime and involves no session, and reporting it as "runtime
 *   'claude-code' missing for session '<adapterId>'" — which it used to — sent
 *   whoever read the log looking for a session that never existed.
 */
function defaultRuntimeFor(
  agentRuntimes: Map<string, AgentRuntimeLike>,
  adapterId: string
): AgentRuntimeLike {
  const runtime =
    agentRuntimes.get('claude-code') ??
    agentRuntimes.get(runtimeRegistry.getDefaultType()) ??
    agentRuntimes.values().next().value;
  if (!runtime) {
    throw new AdapterError(
      `Cannot build the built-in adapter '${adapterId}': this server registered no agent ` +
        `runtimes at all. The composition root must pass 'agentRuntimes' to AdapterManager.`,
      'NO_AGENT_RUNTIMES'
    );
  }
  return runtime;
}

/** Default status for adapters that are not currently running. */
export function defaultAdapterStatus(): AdapterStatus {
  return {
    state: 'disconnected',
    messageCount: { inbound: 0, outbound: 0 },
    errorCount: 0,
  };
}

/**
 * A masked config and live status snapshot for one adapter.
 *
 * @param config - The stored adapter config.
 * @param manifest - Its type's manifest, when known.
 * @param registry - The live registry, for its status when running.
 */
export function buildAdapterView(
  config: AdapterConfig,
  manifest: AdapterManifest | undefined,
  registry: Pick<AdapterRegistry, 'get'>
): { config: AdapterConfig; status: AdapterStatus } {
  const status = {
    id: config.id,
    type: config.type,
    displayName: manifest?.displayName ?? config.type,
    ...(registry.get(config.id)?.getStatus() ?? defaultAdapterStatus()),
  };
  const masked = maskSensitiveFields(config.config as Record<string, unknown>, manifest);
  return { config: { ...config, config: masked }, status };
}

/**
 * A connection paused until its owner confirms its `env:`/`keychain:`
 * references (DOR-3271): what the owner is shown, and how many messages it
 * did not send while paused.
 */
export interface PausedConnection extends ConfirmationSummary {
  /** Messages dropped while paused. Never queued, never replayed. */
  notSent: number;
}

/** The catalog fields for a paused connection, or none. */
function confirmationOf(paused: PausedConnection | undefined): {
  confirmation?: PausedConnection;
} {
  return paused ? { confirmation: { ...paused } } : {};
}

/**
 * What runs in a paused connection's place: it holds the connection's own
 * subjects, so messages meant for it reach it instead of falling through to
 * the pending buffer or the dead-letter queue (`relay-publish.ts`), and it
 * drops every one. Each is counted, none is sent, none is held, so nothing
 * replays after the owner confirms. A dropped message is a `skipped` result:
 * neither a delivery nor a failure.
 */
export class PausedAdapter implements RelayAdapter {
  readonly id: string;
  readonly subjectPrefix: string | readonly string[];
  readonly displayName: string;

  /**
   * Stand in for a connection.
   *
   * @param shape - The connection, built from its unresolved settings and
   *   never started: only its id, subjects and name are read.
   * @param paused - Its paused state, whose count this raises.
   */
  constructor(
    shape: Pick<RelayAdapter, 'id' | 'subjectPrefix' | 'displayName'>,
    private readonly paused: PausedConnection
  ) {
    this.id = shape.id;
    this.subjectPrefix = shape.subjectPrefix;
    this.displayName = shape.displayName;
  }

  /** Nothing to connect. */
  async start(): Promise<void> {}

  /** Nothing to disconnect. */
  async stop(): Promise<void> {}

  /** Drop the message and count it. */
  async deliver(): Promise<DeliveryResult> {
    this.paused.notSent += 1;
    return { success: true, skipped: true, durationMs: 0 };
  }

  /** Not connected: it is waiting for its owner. */
  getStatus(): AdapterStatus {
    return defaultAdapterStatus();
  }
}

/**
 * Build a stored connection, or its {@link PausedAdapter} when it holds an
 * `env:`/`keychain:` reference no person approved for where it now sends. A
 * paused connection keeps its count across rebuilds; one that starts clears it.
 *
 * @param config - The stored connection.
 * @param manifest - Its type's manifest.
 * @param store - The encrypted credential store, which holds its approvals.
 * @param paused - Paused connections by id, updated here.
 * @param build - Builds the real connection under the given approvals.
 * @param probe - Builds it from its unresolved settings, never started.
 */
export async function pauseOrBuild(
  config: AdapterConfig,
  manifest: AdapterManifest | undefined,
  store: CredentialStore,
  paused: Map<string, PausedConnection>,
  build: (approved: ApprovedReferences) => Promise<RelayAdapter | null>,
  probe: () => Promise<RelayAdapter | null>
): Promise<RelayAdapter | null> {
  const approved = approvedNow(config, manifest, await readApprovalRecord(store, config.id));
  if (unapprovedReferences(config, manifest, approved).length === 0) {
    paused.delete(config.id);
    return build(approved);
  }
  const shape = await probe();
  if (!shape) return null;
  const state = {
    ...confirmationSummary(config, manifest),
    notSent: paused.get(config.id)?.notSent ?? 0,
  };
  paused.set(config.id, state);
  return new PausedAdapter(shape, state);
}

/**
 * Test a connection's settings without saving or registering it: build it
 * under a throwaway id, which owns no stored secret, and try to connect.
 *
 * @param type - The adapter type.
 * @param config - The settings to try.
 * @param build - Builds the adapter (secrets resolved under the caller's approvals).
 */
export async function testConfigConnection(
  type: string,
  config: Record<string, unknown>,
  build: (temp: AdapterConfig) => Promise<RelayAdapter | null>
): Promise<{ ok: boolean; error?: string; botUsername?: string }> {
  const id = `__test_${type}_${Date.now()}`;
  const temp = { id, type, enabled: true, builtin: false, config } as AdapterConfig;
  const adapter = await build(temp);
  if (!adapter) return { ok: false, error: 'Failed to create adapter instance' };
  return testAdapterConnection(adapter);
}

/**
 * The adapter catalog: every known type with its configured instances, their
 * live status and masked settings.
 *
 * @param manifests - Manifests by adapter type.
 * @param configs - Every configured instance.
 * @param registry - The live registry, for each running instance's status.
 * @param awaitingConfirmation - Instances paused until their owner confirms
 *   their `env:`/`keychain:` references (DOR-3271).
 */
export function buildAdapterCatalog(
  manifests: ReadonlyMap<string, AdapterManifest>,
  configs: readonly AdapterConfig[],
  registry: Pick<AdapterRegistry, 'get'>,
  awaitingConfirmation: ReadonlyMap<string, PausedConnection>
): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  for (const [type, manifest] of manifests) {
    const instances = configs
      .filter((c) => c.type === type)
      .map((c) => ({
        id: c.id,
        enabled: c.enabled,
        ...(c.label ? { label: c.label } : {}),
        ...confirmationOf(awaitingConfirmation.get(c.id)),
        status: {
          id: c.id,
          type: c.type,
          displayName: manifest.displayName,
          ...(registry.get(c.id)?.getStatus() ?? defaultAdapterStatus()),
        },
        config: maskSensitiveFields((c.config ?? {}) as Record<string, unknown>, manifest),
      }));
    entries.push({ manifest, instances });
  }
  return entries;
}

/**
 * Create an adapter instance from its config.
 *
 * Handles built-in types (telegram, webhook, claude-code) directly,
 * delegates plugin types to {@link loadPluginAdapter}.
 *
 * @param config - The adapter configuration entry
 * @param deps - Dependencies for constructing runtime adapters
 * @param configPath - Absolute path to adapters.json (for plugin resolution)
 * @param onPluginManifest - Callback to register a plugin-discovered manifest
 * @returns The adapter instance, or null for unknown/unloadable types
 */
export async function createAdapter(
  config: AdapterConfig,
  deps: AdapterFactoryDeps,
  configPath: string,
  onPluginManifest?: (type: string, manifest: AdapterManifest) => void
): Promise<RelayAdapter | null> {
  switch (config.type) {
    case 'telegram': {
      const adapter = new TelegramAdapter(config.id, config.config as TelegramAdapterConfig);
      adapter.setLogger(createTaggedLogger(`telegram:${config.id}`));
      return adapter;
    }
    case 'webhook':
      return new WebhookAdapter(config.id, config.config as WebhookAdapterConfig);
    case 'slack': {
      const adapter = new SlackAdapter(config.id, config.config as SlackAdapterConfig);
      adapter.setLogger(createTaggedLogger(`slack:${config.id}`));
      return adapter;
    }
    case 'claude-code': {
      // Every turn the adapter starts goes through the turn port, so it has a
      // run record and the dispatcher's one decision about its chat (spec
      // `turns-survive-restarts` T13): the adapter holds only port-backed
      // stand-ins, never a runtime. Who sent each turn's message, which decides
      // its origin, reaches them through the adapter's own note.
      const notes = new RelayTurnNotes();
      const agentRuntimes = portBackedRuntimes(deps.agentRuntimes, {
        port: relayTurnPort,
        notes,
        originOf: relayTurnOrigin,
        agentIdOf: registeredAgentIdOf,
        chats: {
          isBound: async (sessionId) =>
            (await runtimeRegistry.resolveSessionRuntime(sessionId)).bound,
          forgetUnstarted: (sessionId) => runtimeRegistry.forgetUnstartedSession(sessionId),
        },
        // A task's words wait at the scheduler's source, so a restart ends its run (DOR-5508).
        taskRunWords: relayTaskRunWords,
      });
      // What answers a message that names no runtime; the adapter drives the
      // rest of the map per message (DOR-1614).
      const agentManager = defaultRuntimeFor(agentRuntimes, config.id);
      return new ClaudeCodeAdapter(config.id, config.config as Record<string, unknown>, {
        agentManager,
        agentRuntimes,
        noteTurnStart: notes.note,
        traceStore: deps.traceStore,
        taskStore: deps.taskStore,
        onRefusedAsk: deps.onRefusedAsk,
        agentSessionStore: deps.agentSessionStore,
        // A bound chat's unproven sender marks the turn (DOR-3858), on by default (DOR-4453).
        ...(env.DORKOS_MARK_STRANGER_TURNS ? { markStrangerTurns: true } : {}),
        // What the turn runs on. One resolver for every runtime: the adapter
        // resolves which runtime a message belongs to and asks about THAT one,
        // so the answer is per turn rather than per adapter (DOR-1614).
        resolveExecutionSettings: createTurnExecutionSettingsResolver(),
        // The desk guard for a folder a payload names (spec `agent-home-desk`
        // §3.4): any agent can publish a `cwd`, so the answering agent stands
        // there only when it is that agent's desk.
        // The session's agent is the recorded one, else its folder's (DOR-5038):
        // a chat started in an agent's folder from the command line records none.
        checkTurnDesk: createTurnDeskCheck({
          sessionAgentPath: async (sessionId) => (await sessionAgentById(sessionId)) ?? null,
          placementOf: (agentPath) => resolveSessionCwd({ agentPath }),
        }),
        // Who answers a message addressed to an AGENT rather than a session —
        // the shape an A2A or external MCP message arrives on. The same single
        // copy of the binding-then-manifest ladder rooms and the chat bindings
        // ask, so one agent DM'ing another cannot get a different program than
        // the same agent reached from Telegram would (DOR-1627), and a
        // conversation that already has an owner keeps it (DOR-1774).
        resolveTurnRuntimeType: async ({ agentDirectory, sessionId }) => {
          const facts = await launchFacts({
            agent: agentDirectory,
            ...(sessionId !== null ? { chat: sessionId } : {}),
          });
          // No answer: the adapter keeps its own default runtime (it logs this).
          if (!facts) throw new Error('this computer has not answered which runtime it runs on');
          return facts.runtime;
        },
        // And where that owner gets written. The relay is the only thing that
        // can record it for this shape: a mesh endpoint creates no session, so
        // no session-creation path ever ran for it. First-write-wins inside the
        // registry, so a turn on a conversation somebody already bound changes
        // nothing (DOR-1774).
        //
        // The origin seeds no permission mode: an agent-to-agent DM carries
        // the grant it arrived under, and an absent grant is not consent
        // (DOR-604, DOR-2105).
        //
        // Only a sender stamped as one of our agents is an agent DM. The A2A
        // gateway publishes to the same agent subjects, so everything else is
        // an `outside-sender` origin, which seeds nothing whatever a later
        // change does to agent DMs (spec `trusted-by-default-flip` §4).
        bindSessionRuntime: async ({ sessionId, runtimeType, agentDirectory, from }) => {
          await runtimeRegistry.persistSessionRuntime(
            sessionId,
            runtimeType,
            relayTurnOrigin(from),
            agentDirectory
          );
        },
        // A relay chat that has already run keeps its recorded folder and agent
        // on every turn, after a restart too (DOR-5245). A room-bound chat's
        // room folders are not read here.
        recallChatPlace: async ({ sessionKey }) =>
          (await launchFacts({ chat: sessionKey, place: { kind: 'held' } }))?.chat?.held ?? null,
        // Every approval that arrives on the relay bus is checked here, before
        // the runtime is touched (spec `ask-entitlement` §5.3).
        approvalAuthorizer: deps.approvalAuthorizer,
        // An agent that ends its turn while a helper still works reports back in
        // a turn of its own; this is how that report reaches the inbox of the
        // agent that asked (DOR-2717).
        // Read from the run record through the relay's space face (spec
        // `turns-survive-restarts` §3.4.1, T17b part 2c).
        lateTurns: {
          dispatchMark: ({ sessionKey }) => relayTurnPort()?.lateRunsMark(sessionKey) ?? 0,
          follow: ({ sessionKey, onTurn, onEnd, sinceMark }) => {
            const face = relayTurnPort();
            if (!face) {
              onEnd?.('stopped');
              return () => undefined;
            }
            return face.followLateRuns({
              owner: 'relay',
              chatId: sessionKey,
              windowMs: LATE_RESULT_WINDOW_MS,
              onTurn,
              ...(onEnd !== undefined ? { onEnd } : {}),
              ...(sinceMark !== undefined ? { sinceMark } : {}),
            });
          },
        },
        logger,
      });
    }
    case 'plugin':
      return loadPluginAdapter(config, configPath, onPluginManifest);
    default:
      logger.warn(`[AdapterFactory] Unknown adapter type: ${(config as AdapterConfig).type}`);
      return null;
  }
}

/** Timeout for connection test attempts (ms). */
const CONNECTION_TEST_TIMEOUT_MS = 15_000;

/**
 * Test connectivity for an adapter without registering it.
 *
 * Prefers the adapter's own `testConnection()` method when available.
 * Falls back to a start/stop cycle for adapters without it.
 *
 * @param adapter - The adapter instance to test
 * @returns Result indicating success or failure with an error message
 */
export async function testAdapterConnection(
  adapter: RelayAdapter
): Promise<{ ok: boolean; error?: string; botUsername?: string }> {
  try {
    // Prefer lightweight testConnection() -- avoids starting polling loops,
    // webhook servers, or other long-running processes that can cause
    // conflicts (e.g., Telegram 409) when the real adapter starts later.
    if (adapter.testConnection) {
      let timer: NodeJS.Timeout;
      try {
        return await Promise.race([
          adapter.testConnection(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Connection test timed out')),
              CONNECTION_TEST_TIMEOUT_MS
            );
          }),
        ]);
      } finally {
        clearTimeout(timer!);
      }
    }

    // Fallback: start/stop cycle for adapters without testConnection()
    const noopRelay = {
      publish: async () => ({ messageId: '', deliveredTo: 0 }),
      onSignal: () => () => {},
      subscribe: () => () => {},
    };

    let fallbackTimer: NodeJS.Timeout;
    try {
      await Promise.race([
        adapter.start(noopRelay),
        new Promise<never>((_, reject) => {
          fallbackTimer = setTimeout(
            () => reject(new Error('Connection test timed out')),
            CONNECTION_TEST_TIMEOUT_MS
          );
        }),
      ]);
    } finally {
      clearTimeout(fallbackTimer!);
    }

    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  } finally {
    try {
      await adapter.stop();
    } catch {
      /* swallow stop errors */
    }
  }
}

/**
 * Load a plugin adapter via dynamic import.
 *
 * @param config - The adapter config with plugin source info
 * @param configPath - Absolute path to adapters.json (for relative plugin resolution)
 * @param onPluginManifest - Callback to register a plugin-discovered manifest
 * @returns The loaded adapter instance, or null on failure
 */
async function loadPluginAdapter(
  config: AdapterConfig,
  configPath: string,
  onPluginManifest?: (type: string, manifest: AdapterManifest) => void
): Promise<RelayAdapter | null> {
  if (!config.plugin) {
    logger.warn(`[AdapterFactory] Plugin adapter '${config.id}' missing plugin source config`);
    return null;
  }

  const builtinMap = new Map<string, (id: string, c: Record<string, unknown>) => RelayAdapter>();
  const configDir = dirname(configPath);
  const results = await loadAdapters(
    [
      {
        id: config.id,
        type: config.type,
        enabled: config.enabled,
        plugin: config.plugin,
        config: config.config as Record<string, unknown>,
      },
    ],
    builtinMap,
    configDir
  );

  const result = results[0];
  if (!result) return null;

  // Register plugin manifest if discovered
  if (result.manifest && onPluginManifest) {
    onPluginManifest(config.type, result.manifest);
  }

  return result.adapter;
}
