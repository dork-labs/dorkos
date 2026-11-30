/**
 * Proof D4 for the two trace tools (spec `computer-side-starts-alone` §8, C9b):
 * on the real in-session and external servers each keeps its name, words,
 * search hint, audit name, tier, area and annotations; `relay_get_trace` needs
 * the local token and `relay_get_metrics`, counts only, does not; its
 * listed input gains nothing; an extra argument is still dropped;
 * `relay_get_metrics` still answers structured content; the loopback runtimes
 * are not offered them; and they run only while Relay runs (`requires`). Then
 * Security's term 2: a stored old-name setting decides each call as the hand
 * gate did, on both servers.
 *
 * @module services/relay/agent-tools/__tests__/trace-d4
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { searchHintFrom } from '../../../runtimes/shared/tools/tool-exposure-policy.js';
import { createDorkOsToolServer } from '../../../runtimes/claude-code/mcp-tools/index.js';
import { createExternalMcpServer } from '../../../core/mcp-server.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  readOnlyMcpToolNamesOf,
} from '../../../core/external-mcp/tool-security.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { composeRegistry } from '../../../core/capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../core/capabilities/mcp-projection.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import { TraceStore } from '../../trace-store.js';
import { TRACE_TOOL_NAMES, relayTraceAgentToolsDomain } from '../trace-capabilities.js';

/** The hand tools' words and rows, as they stood before C9b (`trace-tools.ts`, `mcp-tool-tiers.ts`). */
const HAND = {
  relay_get_trace: {
    description: 'Get the full delivery trace for a message. Returns all spans in the trace chain.',
    input: ['messageId'],
    title: 'Read a message trace',
  },
  relay_get_metrics: {
    description:
      'Get aggregate delivery metrics for message delivery. Includes counts, delivery-latency stats ' +
      '(avg, p50, p95, p99, all in ms — null when no deliveries are in the window), and budget rejections.',
    input: [],
    title: 'Read messaging counters',
  },
} as const;

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const METRICS = {
  totalMessages: 3,
  deliveredCount: 2,
  failedCount: 0,
  deadLetteredCount: 1,
  avgDeliveryLatencyMs: 4,
  p50DeliveryLatencyMs: 4,
  p95DeliveryLatencyMs: 5,
  p99DeliveryLatencyMs: 5,
  activeEndpoints: 1,
  budgetRejections: { hopLimit: 0, ttlExpired: 0, cycleDetected: 0, budgetExhausted: 0 },
};
const SPAN = { traceId: 'trace-1', messageId: 'msg-1', subject: 'relay.agent.wren' };
const traceStore = {
  getSpanByMessageId: vi.fn((id: string) => (id === 'msg-1' ? SPAN : undefined)),
  getTrace: vi.fn(() => [SPAN]),
  getMetrics: vi.fn(() => METRICS),
};

/** Tool deps on a computer where Relay runs, or not. */
function deps(withRelay = true): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    ...(withRelay ? { relayCore: {}, traceStore } : {}),
  } as unknown as AgentToolDeps;
}

/** A registered tool, as the MCP SDK keeps it. */
interface Registered {
  description?: string;
  inputSchema?: { shape?: Record<string, unknown> };
  outputSchema?: unknown;
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
  handler: (args: unknown, extra: unknown) => Promise<CallToolResult>;
}

const registered = (server: unknown) =>
  (server as { _registeredTools: Record<string, Registered> })._registeredTools;
const payloadOf = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;

const inSession = registered(createDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));

describe.each(TRACE_TOOL_NAMES)('%s (D4)', (name) => {
  const capability = relayTraceAgentToolsDomain.capabilities.find((c) => c.gateActionId === name)!;

  it('keeps its name and words on both servers, and its search hint in session', () => {
    for (const server of [inSession, external]) {
      expect(server[name]?.description).toBe(HAND[name].description);
    }
    expect(inSession[name]!._meta?.['anthropic/searchHint']).toBe(
      searchHintFrom(HAND[name].description)
    );
  });

  it('keeps its audit name, tier, area and card title', () => {
    expect(capability.auditAction).toBe(`mcp.${name}`);
    expect(capability.tier).toBe('observe');
    expect(capability.area).toBe('messages');
    expect(capability.title).toBe(HAND[name].title);
  });

  it('lists the same input, with no approvalToken', () => {
    for (const server of [inSession, external]) {
      expect(Object.keys(server[name]!.inputSchema?.shape ?? {}).sort()).toEqual([
        ...HAND[name].input,
      ]);
    }
  });

  it('keeps its external annotations; relay_get_trace needs the local token, metrics not', () => {
    expect(external[name]!.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    const guarded = name === 'relay_get_trace';
    expect(readOnlyMcpToolNamesOf(relayTraceAgentToolsDomain).has(name)).toBe(!guarded);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(guarded);
  });
});

describe('the trace tools beside one another (D4)', () => {
  it('answer as before, an extra unknown argument dropped', async () => {
    for (const server of [inSession, external]) {
      const trace = await server.relay_get_trace!.handler({ messageId: 'msg-1', bogus: 1 }, {});
      expect(payloadOf(trace)).toEqual({ traceId: 'trace-1', spans: [SPAN] });
      const missing = await server.relay_get_trace!.handler({ messageId: 'msg-9' }, {});
      expect(missing.isError).toBe(true);
      expect(payloadOf(missing)).toEqual({ error: 'Trace not found', messageId: 'msg-9' });
    }
  });

  it('relay_get_metrics still answers structured content, and lists its result on /mcp', async () => {
    for (const server of [inSession, external]) {
      const result = await server.relay_get_metrics!.handler({}, {});
      expect(result.structuredContent).toEqual(METRICS);
    }
    expect(external.relay_get_metrics!.outputSchema).toBeDefined();
  });

  it('relay_get_metrics answers counts only: no subject, no message text, no metadata', async () => {
    // A real store holding one span with a subject, an error's words and metadata of its own.
    const store = new TraceStore(createTestDb());
    store.insertSpan({
      messageId: 'msg-planted',
      traceId: 'trace-planted',
      subject: 'relay.agent.planted-subject',
      status: 'failed',
      error: 'planted words from a message',
      metadata: { note: 'planted metadata' },
    });
    const withStore = { ...deps(), traceStore: store } as unknown as AgentToolDeps;
    const servers = [
      registered(createDorkOsToolServer(withStore).instance),
      registered(createExternalMcpServer(withStore)),
    ];
    for (const server of servers) {
      const answer = payloadOf(await server.relay_get_metrics!.handler({}, {}));
      expect(Object.keys(answer).sort()).toEqual([
        'activeEndpoints',
        'avgDeliveryLatencyMs',
        'budgetRejections',
        'deadLetteredCount',
        'deliveredCount',
        'failedCount',
        'noSubscriberCount',
        'p50DeliveryLatencyMs',
        'p95DeliveryLatencyMs',
        'p99DeliveryLatencyMs',
        'totalMessages',
      ]);
      const { budgetRejections, ...counts } = answer;
      for (const value of [
        ...Object.values(counts),
        ...Object.values(budgetRejections as object),
      ]) {
        expect(value === null || typeof value === 'number').toBe(true);
      }
      expect(JSON.stringify(answer)).not.toMatch(/planted/);
      expect(answer.failedCount).toBe(1);
    }
  });

  it('are listed nowhere, and refuse by name, while Relay is off', async () => {
    // Relay running is read from its core, which boot hands in only once Relay has
    // started: a trace store on its own does not count.
    const storeOnly = { ...deps(false), traceStore } as unknown as AgentToolDeps;
    const quiet = [
      registered(createDorkOsToolServer(deps(false)).instance),
      registered(createExternalMcpServer(deps(false))),
      registered(createDorkOsToolServer(storeOnly).instance),
      registered(createExternalMcpServer(storeOnly)),
    ];
    for (const server of quiet) {
      for (const name of TRACE_TOOL_NAMES) expect(server[name], name).toBeUndefined();
    }
    const registry = composeRegistry([relayTraceAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps(false),
      runningServices: () => new Set(),
    });
    expect(registry.catalog().capabilities).toEqual([]);
    // Before the input is parsed: a call with no `messageId` still answers that Relay is off.
    const refused = await invokeCapabilityAsMcpResult(registry, 'relay.get_trace', {}, {});
    expect(payloadOf(refused)).toEqual({
      error: 'Agent messaging is off. Turn it on in Settings, under Tools.',
      code: 'SERVICE_NOT_RUNNING',
      service: 'relay',
    });
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides both', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../startup/${path}`, import.meta.url), 'utf8');
    expect(read('agent-tool-reach/loopback-hidden-tools.ts')).toContain('...TRACE_TOOL_NAMES,');
    const source = read('steps/capabilities.ts');
    const hidden = source.slice(source.indexOf('agentServerFactory'));
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      hidden.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('a stored old-name setting decides each tool as the hand gate did (term 2)', () => {
  let config: PermissionConfigInput;

  beforeEach(() => {
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    initPermissionGate({ readConfig: () => config });
  });

  afterEach(() => {
    resetPermissionGate();
  });

  const registry = composeRegistry([relayTraceAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: deps(),
    runningServices: () => new Set(['relay'] as const),
  });
  const rows = TRACE_TOOL_NAMES.flatMap((tool) =>
    (['in-session', 'external'] as const).map((server) => [tool, server] as const)
  );
  const call = (tool: (typeof TRACE_TOOL_NAMES)[number], server: 'in-session' | 'external') =>
    invokeCapabilityAsMcpResult(
      registry,
      relayTraceAgentToolsDomain.capabilities.find((c) => c.gateActionId === tool)!.id,
      tool === 'relay_get_trace' ? { messageId: 'msg-1' } : {},
      { identity: AGENT, sessionId: 'ses-a', mcpServer: server }
    );

  it.each(rows)('%s on %s: a stored Blocked blocks, and nothing is read', async (tool, server) => {
    config.defaults.actions[tool] = 'blocked';
    traceStore.getSpanByMessageId.mockClear();
    traceStore.getMetrics.mockClear();
    expect(payloadOf(await call(tool, server))).toMatchObject({
      capabilityId: tool,
      reason: 'permission_blocked',
    });
    expect(traceStore.getSpanByMessageId).not.toHaveBeenCalled();
    expect(traceStore.getMetrics).not.toHaveBeenCalled();
  });

  it.each(rows)(
    '%s on %s: a stored Ask still reads, as it never changes anything',
    async (tool, server) => {
      config.defaults.actions[tool] = 'ask';
      const result = await call(tool, server);
      expect(result.isError).toBeFalsy();
    }
  );
});
