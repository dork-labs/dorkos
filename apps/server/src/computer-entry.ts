/**
 * The computer entry (spec `computer-side-starts-alone` §7.3, C23a): the part
 * of DorkOS that runs turns, started without the space side.
 *
 * It composes the `infra` and `computer` startup steps (`startup/compose/`)
 * and nothing else from the full server's boot (E3b). The space side reaches
 * it only as {@link ComputerSpacePorts}: in the proof (E1) a test double
 * (`home: 'in-process'`), over the wire clients of the sealed channel to its
 * home (`home: 'wire'`, `startup/compose/computer-wire.ts`, W20). It serves two
 * loopback listeners and nothing else: health, and the connector listener's
 * `/mcp` and `/agent-mcp`. Over the wire its one outbound socket is the dial
 * to the pinned home's origin; with no pin it starts and dials nothing.
 * Its import graph holds no `core/auth` and no `routes/` file
 * (`__tests__/computer-entry-imports.test.ts`).
 *
 * WHY IT BINDS A LITERAL (Security condition C9). Both listeners bind
 * `127.0.0.1`, never `env.DORKOS_HOST`, `localhost` or the host the
 * environment set, and `DORKOS_ALLOW_INSECURE_BIND` refuses the start in every
 * role. `env.ts` lets a person's own computer keep that switch, for the full
 * server's containers; the computer entry owns no network boundary, so nothing
 * here opens one: no network access, no TLS, no ingress and no preview listeners.
 *
 * Nothing selects this entry yet: the CLI keeps loading the full server for
 * every role until C23c, so an agent computer keeps the sealed full server.
 *
 * @module computer-entry
 */
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { createDb, runMigrations, type Db, type DbTransaction } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { UNWIRED_AGENT_FACTS, type AgentFactsPort } from '@dorkos/shared/agent-facts';
import {
  provideChatBirthSources,
  provideRequiredLaunches,
  setCarriedStarterReserver,
  setSpinOffStartupObserver,
  type CarriedStarterReserver,
  type ChatBirthSources,
  type RequiredLaunchSource,
  type SpinOffStartupObserver,
} from '@dorkos/shared/turn-start-hooks';
import { env } from './env.js';
import { resolveDorkHome } from './lib/dork-home.js';
import { initLogger } from './lib/logger.js';
import { initBoundary } from './lib/boundary.js';
import { claimDataHome, openSettings } from './startup/compose/infra.js';
import * as computer from './startup/compose/computer.js';
import { composeComputerWire, type ComputerWireOptions } from './startup/compose/computer-wire.js';
import { realRuntimeRefusal } from './startup/compose/real-runtime-gate.js';
import type { ComputerAsks } from '@dorkos/shared/computer-asks';
import { setConfigPort, type ConfigPort } from './services/core/config-port.js';
import { runtimeRegistry } from './services/core/runtime-registry.js';
import {
  requireSpaceTurns,
  setSpaceTurns,
  unwiredSpaceTurns,
} from '@dorkos/shared/space-turn-port';
import {
  computerSpaceTurns,
  type HomeTurnAnswers,
} from './services/core/runtime-seam/computer-space-turns.js';
import { MessageQueueStore, setMessageQueueStore } from './services/session/message-queue-store.js';
import { createComputerTurnPort } from './services/session/turn-port/computer-turn-port.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from './services/session/turn-port/computer-face.js';
import {
  requireRecordSink,
  setTurnFactsSink,
  type TurnFactsSink,
} from './services/session/turn-port/facts.js';
import { fullLoadWriterReady } from './services/runtimes/claude-code/folder-settings/full-load-line.js';
import { runlessRefusalWriterReady } from './services/runtimes/shared/policy/mark-refusal-report.js';
import {
  liveRunReadReady,
  runlessRenameWriterReady,
} from './services/core/record-producer/record-producer.js';
import {
  launchAuditWriterReady,
  launchChangeReporterReady,
} from './services/session/launch/launch-audit.js';
import { SessionEventStore } from './services/session/session-event-store.js';
import { setSessionEventStore } from './services/session/session-state-projector.js';
import { turnContextStoreReady } from './services/session/turn-context/record-turn-context.js';
import { turnHeldSinkReady } from './services/session/turn-port/pause/turn-held.js';
import { projectConfigActivityReady } from './services/runtimes/codex/app-server/project-config-activity.js';
import { codexAccountFolderActivityReady } from './services/runtimes/codex/transport/account-folder-notice.js';
import { pluginRestartActivityReady } from './services/runtimes/opencode/messaging/project-plugin-recheck.js';
import { accountLoginNoticeSinkReady } from './services/runtimes/claude-code/accounts/account-login-metadata.js';
import { ownFolderWriterReady } from './services/runtimes/claude-code/folder-settings/own-folder-watch.js';
import type { PauseEntry } from './services/session/turn-port/pause/pause-set.js';
import {
  startConnectorRuntimeMcpListener,
  type ConnectorRuntimeMcpListener,
  type ConnectorRuntimeMcpListenerOptions,
} from './services/runtimes/connector-mcp/listener.js';
import { clearsConnectorRuntimeLoopback } from './services/runtimes/connector-mcp/socket-origin.js';

/** The only address the computer entry listens on (Security condition C9). */
export const COMPUTER_ENTRY_HOST = '127.0.0.1';

/**
 * What the computer reads from the space side, and where it reports (§7.3).
 * In the full server `space.ts` fills the same seams in-process.
 */
export interface ComputerSpacePorts {
  /**
   * P1, the tools port's transport: the turn-bound bearers and the two tool
   * servers the connector listener serves. Every hold on a tool call (the
   * outsider marks on `rooms.merge`, `rooms.post` and the rest) runs on the
   * space side of this port, never in a registry on the computer (C8).
   */
  tools: Pick<
    ConnectorRuntimeMcpListenerOptions,
    'principals' | 'serverFactory' | 'agentServerFactory'
  >;
  /** P3, agent facts: an agent's home by its id, and every agent with one. */
  agents: {
    getProjectPath(agentId: string): string | undefined;
    listWithPaths(): { id: string; name: string; projectPath: string }[];
  };
  /** P3, what turn code reads about an agent: its home, its desk, its prompt facts. */
  agentFacts: AgentFactsPort;
  /** P5 and the space face of the turn port: where run facts and records go. */
  facts: TurnFactsSink;
  /**
   * P6, every pause in force, read once before any runtime starts. `undefined`
   * when nothing tells this computer of a pause, which is not "none is paused".
   */
  pauses(): readonly PauseEntry[] | undefined;
  /** P2, the rules object: the space side builds each send's; a throw refuses the turn (C2). */
  rules: computer.ComputerRulesPort;
  /** P4, how computer-side code reads settings and writes `runtimes` and `providers`. */
  config: ConfigPort;
  /** The asks port: only the space side shows a card (§5.7). */
  asks: ComputerAsks;
  /**
   * What the home answers about the turns this computer runs. How a send is
   * bounded is not among them: this computer holds each one to its run's rules
   * object (`computer-space-turns.ts`).
   */
  spaceTurns: HomeTurnAnswers;
  /** What a turn's start reads and tells while it runs (§5.8, C19). */
  turnStartHooks: ComputerTurnStartHooks;
}

/** The space side's hooks into a turn's start (`@dorkos/shared/turn-start-hooks`), all of them. */
export interface ComputerTurnStartHooks {
  /** Who watches a spin-off's first turn now, read at each event. */
  spinOffObserver(): SpinOffStartupObserver | undefined;
  /** Reserve a moved chat's starter. */
  carriedStarter: CarriedStarterReserver;
  /** The rooms' required launches, over this computer's database. */
  requiredLaunches: RequiredLaunchSource<Db | DbTransaction>;
  /** The space rows a chat's birth checks. */
  chatBirthSources: ChatBirthSources<Db | DbTransaction>;
}

/** How a computer entry starts, wherever its home is. */
interface StartComputerBase {
  /** The data directory; `DORK_HOME` (through `resolveDorkHome`) when absent. */
  dorkHome?: string;
  /** The health port; `DORKOS_PORT` when absent, 0 for any free port. */
  port?: number;
  /**
   * The runtimes this computer runs, the first the default. The CLI's role
   * path (C23c) hands in what the role policy allows; the proof hands in the test runtime.
   */
  runtimes: readonly AgentRuntime[];
  /** `exit` stops the process on a refusal, as a started entry does; `throw` reports it (a test). */
  onRefused: 'exit' | 'throw';
}

/**
 * How a computer entry starts: with its space side in this process, as ports
 * (the proof, E1), or over the wire to its pinned home (W20).
 */
export type StartComputerOptions = StartComputerBase &
  (
    | { home: 'in-process'; ports: ComputerSpacePorts }
    | {
        home: 'wire';
        /** Test seams: the socket to the home, the clocks, and the agent ports S4 fills. */
        wire?: Pick<ComputerWireOptions, 'connect' | 'steady' | 'wall' | 'agentPorts'>;
      }
  );

/** A running computer entry. */
export interface ComputerEntry {
  /** The data directory it holds. */
  dorkHome: string;
  /** This computer's face of the turn port: where the space side hands it runs. */
  turns: ComputerTurnPort;
  /** The health address, on loopback. */
  healthUrl: string;
  /** The connector listener's `/mcp` address, on loopback. */
  mcpUrl: string;
  /** The connector listener's `/agent-mcp` address, on loopback. */
  agentMcpUrl: string;
  /** Close the link to the home, both listeners, the database and the lock, in that order. */
  stop(): Promise<void>;
}

/** A start the computer entry refuses before it touches anything. */
export class ComputerStartRefusedError extends Error {
  /**
   * Say what was refused and what to do instead.
   *
   * @param reason - The sentence an operator reads.
   */
  constructor(reason: string) {
    super(reason);
    this.name = 'ComputerStartRefusedError';
  }
}

let markListening: () => void = () => undefined;
/**
 * Resolves once a started computer entry listens, as the full server's
 * `serverListening` does, so the CLI's handle reads either bundle the same way.
 */
export const serverListening = new Promise<void>((resolve) => {
  markListening = resolve;
});

/**
 * The full server's `tunnelManager` export, as a computer has it: a tunnel
 * that never opens. The computer entry has no tunnel, and the CLI prints an
 * address only once one connects.
 */
export const tunnelManager = {
  status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  on(): void {},
};

/**
 * Why a start is refused, or `undefined` when it may go on (C9): the insecure
 * bind switch, in every role.
 */
function bindRefusal(): string | undefined {
  if (!env.DORKOS_ALLOW_INSECURE_BIND) return undefined;
  return 'DORKOS_ALLOW_INSECURE_BIND must not be set for an agent computer: it listens on 127.0.0.1 only. Unset it and start again.';
}

/** Start a Node listener on loopback and resolve with the port it bound. */
async function listenOnLoopback(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, COMPUTER_ENTRY_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Health listener has no address.');
  return address.port;
}

/**
 * The health listener (C10): the connector listener's peer, Host and Origin
 * guard, then `GET /api/health`, which names no agent, chat or run.
 */
function healthServer(boundPort: () => number | undefined): Server {
  return createServer((req, res) => {
    if (!clearsConnectorRuntimeLoopback(req, boundPort())) {
      res.writeHead(403).end();
      return;
    }
    // A parse base for the path alone, never a dial: `.invalid` cannot resolve.
    const pathname = new URL(req.url ?? '/', 'http://computer-entry.invalid').pathname;
    if (req.method !== 'GET' || pathname !== '/api/health') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', side: 'computer' }));
  });
}

/**
 * Open the entry's database. Its connection writes with `synchronous = FULL`,
 * set before the first write (the migrations), so a fact in the outbox is on
 * disk, not only in the write-ahead log, before the turn goes on: it survives
 * a power cut, not only a crash (D20, the plan's ruling 5).
 *
 * @param file - The database file.
 */
export function openComputerDb(file: string): Db {
  const db = createDb(file);
  db.$client.pragma('synchronous = FULL');
  return db;
}

/** Hand every turn-start hook in, before the registry opens the required launches over its database. */
function fillTurnStartHooks(hooks: ComputerTurnStartHooks): void {
  setSpinOffStartupObserver(() => hooks.spinOffObserver());
  setCarriedStarterReserver(hooks.carriedStarter);
  provideRequiredLaunches(hooks.requiredLaunches);
  provideChatBirthSources(hooks.chatBirthSources);
}

/** The type of the runtime that runs no model and touches no folder, for the proofs. */
const PROOF_RUNTIME = 'test-mode';

/**
 * The rows and Activity lines a real runtime leaves beside its run's own records, each through a
 * slot its entry fills. A new slot of that kind is added here; one a runtime holds itself is read
 * in {@link requireHomeWriters}. What marked a turn and what a chat at Full did go home through
 * the turn port, which `requireSpaceTurns` checks.
 */
const HOME_WRITERS: readonly (readonly [ready: () => boolean, line: string])[] = [
  [ownFolderWriterReady, "an agent's changes to its own folder (setOwnFolderWriter)"],
  [fullLoadWriterReady, 'what a Full launch loaded (setFullLoadWriter)'],
  [runlessRefusalWriterReady, 'a refusal in a chat with no run (setRunlessRefusalWriter)'],
  [runlessRenameWriterReady, 'a rename in a chat with no run (setRunlessRenameWriter)'],
  [liveRunReadReady, 'what a chat’s run did, on that run (setLiveRunRead)'],
  [launchChangeReporterReady, 'a launch, at its home (setLaunchChangeReporter)'],
  [launchAuditWriterReady, 'a launch its home could not read (setLaunchAuditWriter)'],
  [projectConfigActivityReady, "a folder's own Codex settings (setProjectConfigActivity)"],
  [codexAccountFolderActivityReady, 'a Codex folder warning (setCodexAccountFolderActivity)'],
  [pluginRestartActivityReady, 'an OpenCode restart (setPluginRestartActivity)'],
  [turnHeldSinkReady, 'a turn a pause held back (setTurnHeldSink)'],
  [accountLoginNoticeSinkReady, 'a new Claude sign-in (setAccountLoginNoticeSink)'],
  [turnContextStoreReady, 'what a turn was sent (setTurnContextStore)'],
];

/**
 * Refuse a real runtime while any of its home's writers is missing: what that
 * writer keeps would leave no line at all, and a rename would lose its marks.
 * The writers are handed in with the wire's reporter (W20). An answer still the
 * port's own closed one, or no word of the home's pauses, refuses it too.
 *
 * @param runtimes - The runtimes this computer is to run.
 * @param pauses - What the home said of its pauses, if anything tells of them.
 */
function requireHomeWriters(
  runtimes: readonly AgentRuntime[],
  pauses: readonly PauseEntry[] | undefined
): void {
  const real = runtimes.filter((runtime) => runtime.type !== PROOF_RUNTIME);
  if (real.length === 0) return;
  const missing = HOME_WRITERS.filter(([ready]) => !ready()).map(([, line]) => line);
  // Claude Code holds this one itself, so it is asked of the runtime.
  const reloads = real.some(
    (runtime) =>
      'setPluginReloadActivity' in runtime &&
      (runtime as { pluginReloadActivity?: unknown }).pluginReloadActivity === undefined
  );
  if (reloads) missing.push('a paid plugin reload (setPluginReloadActivity)');
  const closed = unwiredSpaceTurns();
  const why = [
    ...(missing.length > 0 ? [`nothing writes ${missing.join(', or ')}`] : []),
    ...(closed.length > 0 ? [`its home answers nothing for ${closed.join(', ')}`] : []),
    ...(pauses === undefined ? ['nothing tells it which agents are paused'] : []),
  ];
  if (why.length === 0) return;
  throw new Error(
    `This computer cannot run ${real.map((runtime) => runtime.type).join(', ')}: ${why.join('; ')}.`
  );
}

/** Close a listener and its idle connections. */
async function closeServer(server: Server): Promise<void> {
  server.closeIdleConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Start the computer entry: claim the data directory, open settings and the
 * database, take the space side's ports, listen on loopback, and over the
 * wire dial the pinned home.
 *
 * @param options - See {@link StartComputerOptions}.
 * @returns The running entry.
 * @throws ComputerStartRefusedError When `onRefused` is `throw` and the start is refused.
 */
export async function startComputer(options: StartComputerOptions): Promise<ComputerEntry> {
  const refused =
    bindRefusal() ?? (options.home === 'wire' ? realRuntimeRefusal(options.runtimes) : undefined);
  if (refused) {
    if (options.onRefused === 'throw') throw new ComputerStartRefusedError(refused);
    console.error(`\n${refused}\n`);
    process.exit(1);
  }
  computer.registerComputerFacts();
  const dorkHome = options.dorkHome ?? resolveDorkHome();
  initLogger({ level: env.DORKOS_LOG_LEVEL, logDir: path.join(dorkHome, 'logs') });
  const port = options.port ?? env.DORKOS_PORT;
  const claimed = await claimDataHome(dorkHome, {
    // The lock records a real port: one naming port 0 reads as unreadable, so stale.
    port: port || env.DORKOS_PORT,
    onTaken: options.onRefused === 'throw' ? 'throw' : 'exit',
  });
  let db: Db | undefined;
  const opened: Server[] = [];
  let listener: ConnectorRuntimeMcpListener | undefined;
  let wire: ReturnType<typeof composeComputerWire> | undefined;
  const stop = async () => {
    wire?.close();
    await listener?.close();
    for (const server of opened.splice(0)) await closeServer(server);
    setComputerTurnPort(undefined);
    setTurnFactsSink(undefined);
    setMessageQueueStore(undefined);
    setSessionEventStore(undefined);
    computer.holdTurnRules(null);
    computer.fillAsks(undefined);
    setConfigPort(null);
    setSpaceTurns(null);
    computer.fillAgentFacts(UNWIRED_AGENT_FACTS);
    db?.$client.close();
    claimed.release();
  };
  try {
    openSettings(dorkHome, { onBadSettings: options.onRefused === 'throw' ? 'throw' : 'exit' });
    db = openComputerDb(path.join(dorkHome, 'dork.db'));
    runMigrations(db);
    await initBoundary(env.DORKOS_BOUNDARY);
    let ports: ComputerSpacePorts;
    if (options.home === 'wire') {
      wire = composeComputerWire({
        dorkHome,
        db,
        registry: runtimeRegistry,
        // Not registered yet: each takes the ports it holds itself first.
        runtimes: options.runtimes,
        ...options.wire,
      });
      ports = wire.ports;
    } else {
      ports = options.ports;
    }
    // The space side's seams, before any runtime or dispatcher can start (R4, C17).
    setConfigPort(ports.config);
    setTurnFactsSink(ports.facts);
    requireRecordSink();
    computer.fillAgentFacts(ports.agentFacts);
    const pauses = ports.pauses();
    computer.holdPausesHere(pauses ?? []);
    const heldRules = computer.holdTurnRules(ports.rules);
    computer.fillAsks(ports.asks);
    setMessageQueueStore(new MessageQueueStore(db));
    // Each chat's own log is kept here, over this computer's database, as a full server keeps it.
    setSessionEventStore(new SessionEventStore(db));
    fillTurnStartHooks(ports.turnStartHooks);
    setSpaceTurns(computerSpaceTurns(ports.spaceTurns, heldRules));
    requireSpaceTurns();
    runtimeRegistry.setDb(db);
    requireHomeWriters(options.runtimes, pauses);
    for (const runtime of options.runtimes) runtimeRegistry.register(runtime);
    if (options.runtimes[0]) runtimeRegistry.setDefault(options.runtimes[0].type);
    const turns = createComputerTurnPort({
      meshCore: () => ports.agents,
      roomSessionPlace: () => undefined,
      homeSavesTodos: wire !== undefined,
      registry: runtimeRegistry,
      // Over the wire the home answers asks and stops single items through this face (W20 S2).
      ...(wire
        ? {
            runtimeOf: (sessionId: string) => runtimeRegistry.resolveForSession(sessionId),
            chatOfRun: wire.chatOfRun,
          }
        : {}),
    });
    setComputerTurnPort(turns);

    const bound: { port?: number } = {};
    const health = healthServer(() => bound.port);
    opened.push(health);
    bound.port = await listenOnLoopback(health, port);
    listener = await startConnectorRuntimeMcpListener({
      ...ports.tools,
      acceptInProcessRuntime: Boolean(env.DORKOS_TEST_RUNTIME),
    });
    // The one outbound socket: to the pinned home's origin, and only with a pin.
    wire?.link.keepUp();
    markListening();
    return {
      dorkHome,
      turns,
      healthUrl: `http://${COMPUTER_ENTRY_HOST}:${bound.port}/api/health`,
      mcpUrl: listener.url,
      agentMcpUrl: listener.agentUrl,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
