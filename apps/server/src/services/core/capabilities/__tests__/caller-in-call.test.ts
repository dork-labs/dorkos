/**
 * `context.caller` (spec `send-to-an-agent` §6.2, DOR-5313, Security t1j): one
 * builder sets it from what the gate verified, in one order; a handler sees it
 * frozen; the registry drops any caller the builder did not mint; and only the
 * HTTP dispatcher builds one.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry, type CapabilityHandlerContext } from '../index.js';
import { defineCapability } from '../capability-definition.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import {
  buildCaller,
  buildMcpCaller,
  type CallerBuilderPorts,
  type McpCallerFacts,
} from '../context/caller.js';
import type { RequestFacts } from '../../../../http/request-facts.js';
import type { RequestUser } from '../../auth/session-gate.js';

const PROGRAM_USER: RequestUser = {
  userId: 'owner-1',
  credential: 'api-key',
  credentialId: 'key-nightly',
};

const AGENT = { agentPath: '/projects/scout', displayName: 'Scout', createdAt: '2026-11-28' };

/** The server's answers, with a person rule each case sets. */
function ports(isPerson = false): CallerBuilderPorts {
  return {
    isPerson: () => isPerson,
    ownerAccountId: () => 'owner-1',
    agentIdAt: (agentPath) => (agentPath === AGENT.agentPath ? 'agent-scout' : undefined),
  };
}

/** A request's facts as the gate and the agent-identity step left them. */
function facts(over: {
  headers?: Record<string, string>;
  user?: RequestUser;
  agentIdentity?: typeof AGENT & { inactive?: 'revoked' | 'expired' };
}): RequestFacts {
  return {
    headers: over.headers ?? {},
    user: over.user,
    agentIdentity: over.agentIdentity as RequestFacts['agentIdentity'],
    method: 'POST',
    peerAddress: '127.0.0.1',
    ingress: 'direct',
  } as unknown as RequestFacts;
}

/** A capability that records the context it ran with. */
function world() {
  const seen: CapabilityHandlerContext[] = [];
  const capability = defineCapability({
    id: 'testcaller.read',
    title: 'Read',
    description: 'Records its caller.',
    tier: 'observe',
    area: null,
    areaNote: 'a test',
    input: z.object({}).passthrough(),
    output: z.unknown(),
    surfaces: {},
    invoke: async (_deps, _input, context) => void seen.push(context),
  });
  const registry = composeRegistry([{ name: 'testcaller', capabilities: [capability] }], {
    logger: noopLogger,
  });
  return { seen, registry };
}

/** The caller the handler sees for one request. */
async function seenCaller(request: RequestFacts, isPerson = false) {
  const { seen, registry } = world();
  const callerPass = buildCaller(request, ports(isPerson));
  await registry.invoke('testcaller.read', {}, callerPass ? { callerPass } : {});
  return seen[0]!.caller;
}

describe('the caller, in its order', () => {
  it('is the program a verified key names, frozen', async () => {
    const caller = await seenCaller(facts({ user: PROGRAM_USER, headers: { authorization: 'x' } }));
    expect(caller).toEqual({ kind: 'program', accountId: 'owner-1', keyId: 'key-nightly' });
    expect(Object.isFrozen(caller)).toBe(true);
    expect(() => {
      (caller as { keyId: string }).keyId = 'key-other';
    }).toThrow(TypeError);
  });

  it('is the agent a live token names, whatever key rides beside it', async () => {
    const caller = await seenCaller(
      facts({ user: PROGRAM_USER, agentIdentity: AGENT, headers: { 'x-dorkos-agent': 't' } })
    );
    expect(caller).toEqual({ kind: 'agent', agentId: 'agent-scout' });
  });

  // Architect t1m point 1: a bad agent token beside a good key is never the program.
  it.each([
    ['a token that resolves to nobody', undefined],
    ['a revoked token', { ...AGENT, inactive: 'revoked' as const }],
    ['a token for an agent nobody registered', { ...AGENT, agentPath: '/projects/ghost' }],
  ])('is nobody for %s beside a good key', async (_name, agentIdentity) => {
    const caller = await seenCaller(
      facts({ user: PROGRAM_USER, agentIdentity, headers: { 'x-dorkos-agent': 'bad' } }),
      true
    );
    expect(caller).toBeUndefined();
  });

  it('is nobody on an approval-token retry, whatever key rides beside it', async () => {
    const caller = await seenCaller(
      facts({ user: PROGRAM_USER, headers: { 'x-dorkos-approval': 'approval-1' } }),
      true
    );
    expect(caller).toBeUndefined();
  });

  // The one exception to the case above (spec `send-to-an-agent` §6.2, P52): these act as
  // their caller, so their approvals are bound to its key. Add one only with Security's yes.
  // Opening a terminal binds and names a program's key alone.
  it('keeps its caller on an approved retry only for the capabilities that bind it', () => {
    const binding = composeCapabilityRegistryForDocs()
      .capabilities.filter((capability) => capability.approvalBindsCaller)
      .map(({ id, approvalBindsCaller }) => [id, approvalBindsCaller]);
    expect(Object.fromEntries(binding)).toEqual({
      'agent.send': true,
      'runs.halt': true,
      'terminal.create': 'programs',
    });
  });

  it('is the person only by the person rule, with the owner’s account', async () => {
    expect(await seenCaller(facts({}), true)).toEqual({ kind: 'person', accountId: 'owner-1' });
    expect(
      await seenCaller(facts({ user: { userId: 'owner-1', credential: 'cookie' } }), true)
    ).toEqual({ kind: 'person', accountId: 'owner-1' });
    expect(await seenCaller(facts({}), false)).toBeUndefined();
  });
});

describe('the caller on /mcp, from its gate (D11)', () => {
  /** The caller a tool's handler sees for one `/mcp` decision. */
  async function mcpCaller(
    decision: Omit<McpCallerFacts, 'agentIdentityPresented' | 'networkTurnHeld'>
  ) {
    const { seen, registry } = world();
    const callerPass = buildMcpCaller(
      {
        agentIdentityPresented: decision.agentIdentity !== undefined,
        networkTurnHeld: false,
        ...decision,
      },
      ports()
    );
    await registry.invoke('testcaller.read', {}, callerPass ? { callerPass } : {});
    return seen[0]!.caller;
  }

  it.each([
    [
      'a verified key',
      { user: PROGRAM_USER },
      { kind: 'program', accountId: 'owner-1', keyId: 'key-nightly' },
    ],
    [
      'a live agent token beside a key',
      { user: PROGRAM_USER, agentIdentity: AGENT },
      { kind: 'agent', agentId: 'agent-scout' },
    ],
    [
      'a revoked agent token beside a key',
      { user: PROGRAM_USER, agentIdentity: { ...AGENT, inactive: 'revoked' as const } },
      undefined,
    ],
    [
      'the local token',
      { peer: 'local-token' as const },
      { kind: 'peer', credential: 'local-token' },
    ],
    ['a cookie', { user: { userId: 'owner-1', credential: 'cookie' as const } }, undefined],
    ['no credential', {}, undefined],
  ])('names %s as the HTTP order does', async (_name, decision, expected) => {
    expect(await mcpCaller(decision)).toEqual(expected);
  });
});

describe('a caller nobody minted', () => {
  it('is dropped by the registry: a hand-built program caller never reaches a handler', async () => {
    const { seen, registry } = world();
    const forged = { identity: { kind: 'program', accountId: 'owner-1', keyId: 'key-forged' } };
    await registry.invoke('testcaller.read', {}, {
      callerPass: forged,
      caller: forged.identity,
    } as never);
    expect(seen[0]!.caller).toBeUndefined();
  });

  it('is never read off the input', async () => {
    const { seen, registry } = world();
    await registry.invoke('testcaller.read', {
      caller: { kind: 'program', accountId: 'owner-1', keyId: 'key-forged' },
    });
    expect(seen[0]!.caller).toBeUndefined();
  });

  it('is built by the HTTP dispatcher and the /mcp route alone', () => {
    const src = fileURLToPath(new URL('../../../../', import.meta.url));
    const builders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (name === '__tests__' || name === 'node_modules') continue;
        if (statSync(file).isDirectory()) walk(file);
        else if (/\.ts$/.test(name) && /build(Mcp)?Caller\(/.test(readFileSync(file, 'utf8'))) {
          builders.push(path.relative(src, file).split(path.sep).join('/'));
        }
      }
    };
    walk(src);
    expect(builders.sort()).toEqual([
      'routes/capability-caller.ts',
      'services/core/capabilities/context/caller.ts',
    ]);
  });
});
