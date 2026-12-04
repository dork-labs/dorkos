/**
 * The `program` caller bar (DOR-5463, Security t1j round 2 term a): it joins the one closed
 * caller-bar list; compose refuses it beside a person-only audience, beside any other bar's own
 * words or hold, with a network mode and with an MCP surface; and the registry lets a call through
 * only when the server's one caller builder named a program. Every other caller hears the same
 * fixed code, and the handler never runs. The HTTP rows (a cookie, a cookie plus a key, an agent
 * bearer, on REST and `/invoke`) are in `conversations/claims/__tests__/program-claim-doors.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry } from '../index.js';
import { defineCapability } from '../capability-definition.js';
import { buildCaller, type CallerBuilderPorts } from '../context/caller.js';
import type { RequestFacts } from '../../../../http/request-facts.js';
import type { RequestUser } from '../../auth/session-gate.js';

const ran: unknown[] = [];

const barred = defineCapability({
  id: 'testbar.program',
  title: 'Barred',
  description: 'Behind the program bar.',
  tier: 'act',
  area: null,
  areaNote: 'a test',
  input: z.object({}).strict(),
  output: z.unknown(),
  surfaces: {
    http: { method: 'post', path: '/api/testbar/program', callerBar: 'program' },
  },
  invoke: async (_deps, _input, context) => {
    ran.push(context.caller);
    return context.caller;
  },
});

const compose = (capability: typeof barred) =>
  composeRegistry([{ name: 'testbar', capabilities: [capability] }], { logger: noopLogger });

describe('compose', () => {
  it('takes the bar on an HTTP surface with no audience and no MCP surface', () => {
    expect(() => compose(barred)).not.toThrow();
  });

  const http = barred.surfaces.http!;
  const own = /"testbar\.program" has the program bar/;
  it.each([
    ['a person-only audience', { http: { ...http, audience: 'person' } }, {}, own],
    [
      'a person-only hint',
      { http: { ...http, agentsUse: 'Agents read a heartbeat with heartbeat_status.' } },
      {},
      own,
    ],
    [
      'the account-decision bar’s words',
      {
        http: {
          ...http,
          ownerOnly:
            'Only the owner of this DorkOS can manage the connections on its DorkOS account.',
        },
      },
      {},
      /"testbar\.program" names an owner sentence but not the account-decision bar/,
    ],
    [
      'the person bar’s words',
      { http: { ...http, personCopy: { code: 'operator_only', subject: 'x', agent: 'No.' } } },
      {},
      /"testbar\.program" names person bar copy but not the person bar/,
    ],
    [
      'an MCP surface',
      { http, mcp: { toolName: 'testbar_program', servers: ['external'] } },
      {},
      own,
    ],
    ['a network mode', { http }, { network: 'lowers-power' }, own],
    [
      'a confirm-first hold',
      { http },
      { confirmFirst: { bar: 'front-door', subject: 'x', kind: 'x', target: 'x', reason: 'x' } },
      own,
    ],
  ])('refuses the program bar with %s', (_name, surfaces, extra, why) => {
    const capability = { ...barred, ...extra, surfaces } as typeof barred;
    expect(() => compose(capability)).toThrow(why);
  });
});

const PROGRAM: RequestUser = { userId: 'owner-1', credential: 'api-key', credentialId: 'key-1' };
const AGENT = { agentPath: '/agents/scout', displayName: 'Scout', createdAt: '2026-11-29' };

const ports: CallerBuilderPorts = {
  isPerson: (facts) => facts.agentIdentity === undefined,
  ownerAccountId: () => 'owner-1',
  agentIdAt: (agentPath) => (agentPath === AGENT.agentPath ? 'agent-scout' : undefined),
};

/** A request's facts, as the gate and the agent-identity step left them. */
function facts(over: {
  headers?: Record<string, string>;
  user?: RequestUser;
  agentIdentity?: typeof AGENT;
}): RequestFacts {
  return {
    headers: over.headers ?? {},
    user: over.user,
    agentIdentity: over.agentIdentity,
    method: 'POST',
    peerAddress: '127.0.0.1',
    ingress: 'direct',
  } as unknown as RequestFacts;
}

describe('the bar, in the registry', () => {
  it('lets a verified program through, and the handler reads it from context.caller', async () => {
    const callerPass = buildCaller(facts({ user: PROGRAM }), ports);
    await expect(compose(barred).invoke('testbar.program', {}, { callerPass })).resolves.toEqual({
      kind: 'program',
      accountId: 'owner-1',
      keyId: 'key-1',
    });
  });

  it.each([
    ['no caller at all (in-process, in-session)', undefined],
    ['the person at this computer', facts({})],
    ['a signed-in browser session', facts({ user: { userId: 'owner-1', credential: 'cookie' } })],
    [
      'an agent’s live token beside a key',
      facts({ user: PROGRAM, agentIdentity: AGENT, headers: { 'x-dorkos-agent': 't' } }),
    ],
    [
      'an agent header that resolves to nobody, beside a key',
      facts({ user: PROGRAM, headers: { 'x-dorkos-agent': 'bad' } }),
    ],
    [
      'an approval-token retry beside a key',
      facts({ user: PROGRAM, headers: { 'x-dorkos-approval': 'approval-1' } }),
    ],
    ['the seeded legacy MCP key (a peer)', facts({ user: { ...PROGRAM, legacyMcpKey: true } })],
  ])('refuses %s with the one fixed code, and runs nothing', async (_name, request) => {
    ran.length = 0;
    const callerPass = request ? buildCaller(request, ports) : undefined;
    await expect(
      compose(barred).invoke('testbar.program', {}, callerPass ? { callerPass } : {})
    ).rejects.toMatchObject({
      payload: {
        code: 'PROGRAM_KEY_REQUIRED',
        error: 'Only a program with its own API key can do that.',
      },
    });
    expect(ran).toEqual([]);
  });

  it('refuses a program caller nobody minted, built by hand', async () => {
    const forged = { identity: { kind: 'program', accountId: 'owner-1', keyId: 'key-forged' } };
    await expect(
      compose(barred).invoke('testbar.program', {}, { callerPass: forged } as never)
    ).rejects.toMatchObject({ payload: { code: 'PROGRAM_KEY_REQUIRED' } });
  });
});
