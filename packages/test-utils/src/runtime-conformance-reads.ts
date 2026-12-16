/**
 * Read cases shared by local runtimes and the computer wire. The caller seeds
 * the chat, supplies any stronger fixture expectations and owns turn setup.
 *
 * @module test-utils/runtime-conformance-reads
 */
import { expect, onTestFinished } from 'vitest';
import type { AgentRuntime, RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import {
  CommandRegistrySchema,
  ModelOptionSchema,
  SessionSchema,
  SubagentInfoSchema,
  TaskItemSchema,
} from '@dorkos/shared/schemas';
import type { SessionListEvent } from '@dorkos/shared/session-stream';
import { evaluateSessionListStream } from './runtime-conformance-session-list.js';

/** Valid `DependencyCheck.status` values per the AgentRuntime contract. */
const DEPENDENCY_STATUSES = ['satisfied', 'missing', 'outdated'];

/** Every documented boolean capability flag on {@link RuntimeCapabilities}. */
const BOOLEAN_CAPABILITY_FLAGS = [
  'supportsToolApproval',
  'supportsCostTracking',
  'supportsResume',
  'supportsMcp',
  'supportsManagedMcpServers',
  'supportsQuestionPrompt',
  'supportsPlugins',
  'supportsAccounts',
] as const satisfies readonly (keyof RuntimeCapabilities)[];

type Runtime = { runtime: AgentRuntime };
type Project = Runtime & { projectDir: string };
type Chat = Project & { sessionId: string };

/** Make the actual request, check its portable contract and return the unmodified reply. */
export const runtimeReads = {
  async listSessions({ runtime, projectDir }: Project) {
    const sessions = await runtime.listSessions(projectDir);
    expect(Array.isArray(sessions)).toBe(true);
    for (const session of sessions) expect(typeof session.id).toBe('string');
    return sessions;
  },
  async getSession({ runtime, projectDir, sessionId }: Chat) {
    // Backends that hydrate metadata from a native store may legitimately
    // return null before the first turn — the contract is "Session or
    // null", never a throw.
    const session = await runtime.getSession(projectDir, sessionId);
    if (session !== null) {
      // The wire shape a runtime's own returned Session must satisfy —
      // in particular `permissionMode`, which is the id THIS runtime
      // reports and may sit outside the shared `PermissionMode` enum
      // (test-mode's is `always-allow`). A runtime that reports a mode
      // `SessionSchema` cannot parse gets silently dropped everywhere the
      // session list is broadcast (`SessionListBroadcaster`), which is
      // exactly the defect this parse pins shut (DOR-851).
      const parsed = SessionSchema.safeParse(session);
      expect(
        parsed.success,
        `runtime.getSession() returned a Session that fails SessionSchema: ${
          parsed.success ? '' : parsed.error.message
        }`
      ).toBe(true);
      expect(session.id).toBe(sessionId);
      // The runtime tag is the aggregation key (ADR-0310) — an adapter
      // must stamp its own type, never another runtime's.
      expect(session.runtime).toBe(runtime.type);
      // Context reading is OPTIONAL per runtime (fleet-context-health,
      // DOR-113): no adapter is forced to produce one. Only assert the
      // shape WHEN present — never assert presence.
      if (session.contextTokens !== undefined) {
        expect(typeof session.contextTokens).toBe('number');
      }
      if (session.lastAutoCompactAt !== undefined) {
        expect(typeof session.lastAutoCompactAt).toBe('string');
      }
      if (session.userLastMessageAt !== undefined) {
        expect(typeof session.userLastMessageAt).toBe('string');
      }
    }

    return session;
  },
  async getMessageHistory({ runtime, projectDir, sessionId }: Chat) {
    const history = await runtime.getMessageHistory(projectDir, sessionId);
    expect(Array.isArray(history)).toBe(true);
    for (const message of history) {
      expect(typeof message.id).toBe('string');
      expect(typeof message.role).toBe('string');
    }

    return history;
  },
  async getSessionTasks({ runtime, projectDir, sessionId }: Chat) {
    const tasks = await runtime.getSessionTasks(projectDir, sessionId);
    TaskItemSchema.array().parse(tasks);
    return tasks;
  },
  async getSessionETag({ runtime, projectDir, sessionId }: Chat) {
    const tag = await runtime.getSessionETag(projectDir, sessionId);
    if (tag !== null) expect(typeof tag).toBe('string');
    return tag;
  },
  async getLastMessageIds({ runtime, sessionId }: Chat) {
    const ids = await runtime.getLastMessageIds(sessionId);
    if (ids !== null)
      expect(ids).toMatchObject({ user: expect.any(String), assistant: expect.any(String) });
    return ids;
  },
  async readFromOffset({ runtime, projectDir, sessionId, offset = 0 }: Chat & { offset?: number }) {
    const result = await runtime.readFromOffset(projectDir, sessionId, offset);
    expect(typeof result.content).toBe('string');
    expect(Number.isSafeInteger(result.newOffset)).toBe(true);
    expect(result.newOffset).toBeGreaterThanOrEqual(0);
    return result;
  },
  async getSupportedModels({ runtime }: Runtime) {
    const models = await runtime.getSupportedModels();
    ModelOptionSchema.array().parse(models);
    return models;
  },
  async getSupportedSubagents({ runtime }: Runtime) {
    const subagents = await runtime.getSupportedSubagents();
    SubagentInfoSchema.array().parse(subagents);
    return subagents;
  },
  async checkDependencies({ runtime }: Runtime) {
    const checks = await runtime.checkDependencies();

    expect(Array.isArray(checks)).toBe(true);
    for (const check of checks) {
      expect(typeof check.name).toBe('string');
      expect(check.name.length).toBeGreaterThan(0);
      expect(typeof check.description).toBe('string');
      expect(check.description.length).toBeGreaterThan(0);
      expect(DEPENDENCY_STATUSES, `invalid dependency status '${String(check.status)}'`).toContain(
        check.status
      );
    }

    return checks;
  },
  async getCommands({ runtime, projectDir }: Project) {
    const registry = await runtime.getCommands(false, projectDir);
    CommandRegistrySchema.parse(registry);
    return registry;
  },
};

/** Check identity and capability declarations even when a linked computer is away. */
export function readRuntimeCapabilities(runtime: AgentRuntime) {
  const capabilities = runtime.getCapabilities();

  expect(typeof capabilities.type).toBe('string');
  expect(capabilities.type.length).toBeGreaterThan(0);
  // The instance identifier and its declared capabilities must agree.
  expect(capabilities.type).toBe(runtime.type);

  for (const flag of BOOLEAN_CAPABILITY_FLAGS) {
    expect(typeof capabilities[flag], `capabilities.${flag} must be a boolean`).toBe('boolean');
  }

  expect(
    Array.isArray(capabilities.nativeContext),
    'capabilities.nativeContext must be an array'
  ).toBe(true);
  expect(capabilities.features, 'capabilities.features must be an object').toBeTypeOf('object');
  expect(capabilities.features).not.toBeNull();

  return capabilities;
}

/** Validate the actual list stream, preserving a local silence waiver and bounded cleanup. */
export async function readSessionListEvents(
  runtime: AgentRuntime,
  opts: Parameters<AgentRuntime['subscribeSessionList']>[0],
  { silentReason, count = 1 }: { silentReason?: string; count?: 1 | 2 } = {}
): Promise<SessionListEvent[]> {
  const iterator = runtime.subscribeSessionList(opts)[Symbol.asyncIterator]();
  // A native watcher can take seconds to close on macOS (DOR-1085).
  // Await teardown on Vitest's hook clock, outside the read's deadline.
  onTestFinished(async () => {
    await iterator.return?.();
  });

  const events: SessionListEvent[] = [];
  for (let i = 0; i < count; i++) {
    const failure = await evaluateSessionListStream(iterator, silentReason, (event) =>
      events.push(event)
    );
    if (failure !== null) expect.fail(failure);
  }
  return events;
}
