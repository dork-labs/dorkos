/**
 * Wiring for app-server transport tests: a real pool and transport over the
 * fake app-server host, with real thread keys and a recorded binding.
 */
import path from 'node:path';
import type { StreamEvent } from '@dorkos/shared/types';
import { ConnectorThreadKeyRegistry } from '../../../connectors/principal/thread-keys.js';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import type { CreditsRelay } from '../../../core/cloud/credits-relay.js';
import { CodexAppServerPool } from '../app-server/process-pool.js';
import type { HeavyAskDeps } from '../app-server/load-gate-hold.js';
import { createCodexTransport, type CodexTransportKind } from '../transport/index.js';
import type { CodexCompactRequest, CodexTurnRequest } from '../transport/codex-transport.js';
import { createCodexEventContext } from '../event-mapper.js';
import { FakeAppServerHost } from './fake-app-server.js';

/** Synthetic filesystem roots for checking file approvals without a real account. */
export function approvalFileRoots() {
  const home = path.resolve('fixture-person');
  const cwd = path.join(home, 'project');
  return {
    home,
    cwd,
    data: path.join(home, 'data'),
    accounts: [],
    agentFolders: [cwd],
    agentHomes: [],
  };
}

/** The person's home the harness runs on. */
export const PERSON_HOME = '/fake/person/.codex';
/** The credits home the harness runs on (matches nothing on disk). */
export const CREDITS_ENV_HOME = '/fake/credits';

/** Options for {@link makeAppServerHarness}. */
export interface AppServerHarnessOptions {
  /** Selected personal home; changing it models switching accounts. */
  personHome?: () => string;
  /** A persisted setting, including the legacy exec value. */
  setting?: CodexTransportKind;
  /** Wire connector tools (and thread keys). */
  withConnectorTools?: boolean;
  /** Provide a credits relay. */
  relay?: CreditsRelay;
  /** Stop-ack bound. */
  stopAckMs?: number;
  /** Bound on a compaction's turn opening. */
  compactionStartMs?: number;
  /** When an unanswered request is declined. */
  interactionExpireMs?: number;
  /** Background-work timings. */
  backgroundWork?: { coalesceMs?: number; ceilingMs?: number };
  /** The realpath seam; defaults to prefixing `/real`. */
  realpath?: (path: string) => string;
  /** The load gate a heavy command's ask waits in (DOR-4209). */
  loadGate?: HeavyAskDeps;
}

/**
 * Build a pool and transport over a fake host.
 *
 * @param options - What to wire.
 */
export function makeAppServerHarness(options: AppServerHarnessOptions = {}) {
  const host = new FakeAppServerHost();
  const pool = new CodexAppServerPool({ spawn: host.spawn, timing: { shutdownStepMs: 20 } });
  const threadKeys = new ConnectorThreadKeyRegistry();
  const tools = options.withConnectorTools
    ? ({
        principals: {} as ConnectorRuntimeTools['principals'],
        threadKeys,
        listenerUrl: 'http://127.0.0.1:9999/mcp',
        agentToolsUrl: 'http://127.0.0.1:9999/agent',
        isConnectorCapabilityId: () => false,
      } satisfies ConnectorRuntimeTools)
    : undefined;
  const transport = createCodexTransport(options.setting ?? 'app-server', {
    pool,
    mountTargets: false,
    connectorTools: () => tools,
    ...(options.relay ? { creditsRelay: () => options.relay } : {}),
    environment: {
      person: () => ({ PATH: '/usr/bin', CODEX_HOME: options.personHome?.() ?? PERSON_HOME }),
      credits: () => ({ PATH: '/usr/bin', CODEX_HOME: CREDITS_ENV_HOME }),
    },
    realpath: options.realpath ?? ((path) => `/real${path}`),
    stopAckMs: options.stopAckMs ?? 300,
    ...(options.compactionStartMs !== undefined
      ? { compactionStartMs: options.compactionStartMs }
      : {}),
    ...(options.interactionExpireMs !== undefined
      ? { interactionExpireMs: options.interactionExpireMs }
      : {}),
    backgroundWork: { coalesceMs: 20, ...options.backgroundWork },
    ...(options.loadGate ? { loadGate: options.loadGate } : {}),
  });
  const bindings: Array<{ sessionId: string; threadId: string; replaces?: string }> = [];

  /** A turn request with sensible defaults. */
  const request = (
    overrides: Partial<CodexTurnRequest> & { sessionId: string }
  ): CodexTurnRequest => ({
    binary: '/opt/codex',
    boundThreadId: undefined,
    cwd: '/project',
    settings: { permissionMode: 'default' },
    writableDirectories: [],
    prompt: 'hello',
    launch: { home: 'person' },
    tools: {
      agentTokenEnv: {},
      managed: { servers: {}, env: {} },
      dorkosTools: null,
      connectorTools: null,
    },
    signal: new AbortController().signal,
    events: createCodexEventContext(overrides.sessionId),
    onThreadBound: (threadId, replaces) =>
      bindings.push({
        sessionId: overrides.sessionId,
        threadId,
        ...(replaces ? { replaces } : {}),
      }),
    ...overrides,
  });

  /** Drain a turn. */
  const run = async (turn: CodexTurnRequest): Promise<StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const event of transport.runTurn(turn)) events.push(event);
    return events;
  };

  /** Drain a compaction of the session's thread. */
  const compact = async (
    overrides: Partial<CodexCompactRequest> & { sessionId: string }
  ): Promise<StreamEvent[]> => {
    const { binary, boundThreadId, cwd, settings, launch, signal, events, onThreadBound } =
      request(overrides);
    const out: StreamEvent[] = [];
    for await (const event of transport.compact({
      binary,
      sessionId: overrides.sessionId,
      boundThreadId,
      cwd,
      settings,
      launch,
      signal,
      events,
      onThreadBound,
    })) {
      out.push(event);
    }
    return out;
  };

  return { host, pool, transport, threadKeys, tools, bindings, request, run, compact };
}
