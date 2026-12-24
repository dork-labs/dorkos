/**
 * Security's rows for the loopback listener through the tools port (spec
 * `computer-side-starts-alone` §5.1, C10-5; t2d's #4934 sweep F1, F2, W1).
 *
 * F1: every mark and gate decision is read from the caller facts a call
 * carries (the verified principal, its chat, its identity and the surface:
 * `mark-caller-turn.ts`, the registry's gate). So a call through the port
 * carries exactly the facts the direct projection carried, on Codex and on
 * OpenCode, `mcpServer` included; the port adds only the caller's hidden set.
 * F2: a Blocked tool and a compaction tool, called by name, run nothing.
 * W1: `request_permission` cannot reach a tool hidden from its caller.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { noopLogger } from '@dorkos/shared/logger';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
  type CapabilityInvocationContext,
} from '../../../core/capabilities/index.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import { registerCapabilitiesAsMcpTools } from '../../../core/external-mcp/capability-mcp-tools.js';
import { permissionsDomain } from '../../../core/permissions/permission-capabilities.js';
import { createServerPrincipal } from '../../../connectors/principal/server-principal.js';
import { compactionToolsHiddenFor } from '../../../session/agent-compaction/compaction-capabilities.js';
import { agentRuntimeCallerFacts } from '../agent-runtime-server.js';
import { agentToolsTestServer, liveRunReads } from './agent-tools-test-server.js';

const identity = {
  agentPath: '/agents/a',
  displayName: 'Agent A',
  createdAt: '2026-09-08T00:00:00.000Z',
} as unknown as AgentIdentity;

function principalOn(runtime: 'codex' | 'opencode' | 'doe') {
  return createServerPrincipal({
    kind: 'runtime',
    owner: { kind: 'local_install', installationId: 'install-a' },
    bindingId: `binding-${runtime}`,
    runtime,
    canonicalSessionId: `session-${runtime}`,
    agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB',
    agentPath: '/agents/a',
    canonicalCwd: '/work/a',
  });
}

/** A probe tool on the in-session server that records each call's context. */
function probe(toolName: string, seen: CapabilityInvocationContext[], ran = vi.fn()) {
  return defineCapability({
    id: `probe.${toolName}`,
    title: `Probe ${toolName}`,
    description: 'Records the caller facts a call carries.',
    tier: 'observe',
    area: null,
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    surfaces: { mcp: { toolName, servers: ['in-session'] } },
    invoke: async (_deps, _input, context) => {
      ran();
      seen.push(context as CapabilityInvocationContext);
      return { ok: true };
    },
  });
}

function registryOf(capabilities: ReturnType<typeof probe>[]) {
  const domain: CapabilityDomain = { name: 'probe', capabilities };
  const deps = { logger: noopLogger } as Parameters<typeof composeRegistry>[1];
  const registry = composeRegistry([domain, permissionsDomain], deps);
  deps.registry = registry;
  return registry;
}

async function connect(server: McpServer) {
  const client = new Client({ name: 'agent-runtime-port-rows', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

/**
 * The facts a handler saw, without the per-call signal and the port's own
 * runtime-hidden set and inner-call door (§5.11), which only the port sets.
 */
function factsOf(context: CapabilityInvocationContext) {
  const {
    signal: _signal,
    runtimeHiddenToolNames: _hidden,
    subCall: _subCall,
    ...facts
  } = context as CapabilityInvocationContext & {
    signal?: unknown;
  };
  return facts;
}

describe('a call through the port carries the facts marks and decisions are read from (F1)', () => {
  it.each(['codex', 'opencode'] as const)('%s', async (runtime) => {
    const principal = principalOn(runtime);
    const seen: CapabilityInvocationContext[] = [];
    const registry = registryOf([probe('whoami_probe', seen)]);

    const direct = new McpServer({ name: 'dorkos', version: 'test' });
    registerCapabilitiesAsMcpTools(direct, registry, 'in-session', {
      ...agentRuntimeCallerFacts(principal, identity),
      cwd: '/agents/a',
      serverPrincipal: principal,
    });
    await (await connect(direct)).callTool({ name: 'whoami_probe', arguments: {} });
    await (
      await connect(await agentToolsTestServer(registry, principal, identity))
    ).callTool({ name: 'whoami_probe', arguments: {} });

    const [before, after] = seen;
    expect(after!.mcpServer).toBe('in-session');
    expect(after!.serverPrincipal).toBe(principal);
    expect(after!.subCall).toEqual(expect.any(Function));
    expect(factsOf(after!)).toEqual(factsOf(before!));
  });
});

describe('a hidden tool called by name through the listener runs nothing (F2)', () => {
  const compaction = compactionToolsHiddenFor({
    commandIntents: { compact: { supported: false } },
  });

  it.each([
    ['a Blocked tool', 'blocked_probe'],
    ['a compaction tool on a runtime that cannot compact', compaction[0]!],
  ])('%s', async (_case, name) => {
    const ran = vi.fn();
    const registry = registryOf([probe(name, [], ran)]);
    const client = await connect(
      await agentToolsTestServer(registry, principalOn('codex'), identity, new Set([name]))
    );
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name);
    const answer = await client.callTool({ name, arguments: {} });
    expect(answer.isError).toBe(true);
    expect(ran).not.toHaveBeenCalled();
  });
});

/** request_permission's answer, as the agent reads it. */
async function askFor(
  runtime: 'codex' | 'opencode' | 'doe',
  action: string,
  sets: { hidden: Set<string>; runtimeHidden: Set<string> },
  ran = vi.fn()
) {
  const registry = registryOf([probe('hidden_probe', [], ran)]);
  const principal = principalOn(runtime);
  const client = await connect(
    await agentToolsTestServer(
      registry,
      principal,
      identity,
      sets.hidden,
      liveRunReads(principal),
      sets.runtimeHidden
    )
  );
  const result = await client.callTool({
    name: 'request_permission',
    arguments: { action, arguments: {}, reason: 'I need it.' },
  });
  return (result.content as Array<{ text: string }>)[0]!.text;
}

describe('request_permission cannot reach a tool its runtime is not shown (W1)', () => {
  const runtimeHidden = {
    hidden: new Set(['hidden_probe']),
    runtimeHidden: new Set(['hidden_probe']),
  };

  it.each([
    'hidden_probe',
    'probe.hidden_probe',
    'mcp__dorkos__hidden_probe',
    'Hidden_Probe',
    ' hidden_probe ',
  ])('naming it as %j reads like an action that does not exist', async (action) => {
    const ran = vi.fn();
    const text = await askFor('codex', action, runtimeHidden, ran);
    expect(JSON.parse(text)).toMatchObject({ code: 'UNKNOWN_ACTION' });
    expect(ran).not.toHaveBeenCalled();
  });
});

describe('request_permission still asks past Blocked (W1b)', () => {
  const blocked = { hidden: new Set(['hidden_probe']), runtimeHidden: new Set<string>() };

  it.each(['codex', 'opencode', 'doe'] as const)(
    'on %s a Blocked name goes through its own decision, never "no such action"',
    async (runtime) => {
      const ran = vi.fn();
      const text = await askFor(runtime, 'hidden_probe', blocked, ran);
      expect(text).not.toContain('UNKNOWN_ACTION');
      // Nothing blocks it in this registry, so the decision lets it run.
      expect(ran).toHaveBeenCalledOnce();
    }
  );
});
