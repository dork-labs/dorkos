/**
 * The `chat-turn` caller bar's compose rules (DOR-3040, Security t1j term 1): it joins the one
 * closed caller-bar list, and compose refuses it beside a person-only audience, beside any other
 * bar's own words or hold, and with an MCP surface. A registry composed without the bar's reads
 * refuses every call the same way it refuses a caller with no token.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry } from '../index.js';
import { defineCapability } from '../capability-definition.js';

const barred = defineCapability({
  id: 'testbar.chat_turn',
  title: 'Barred',
  description: 'Behind the chat-turn bar.',
  tier: 'observe',
  area: null,
  areaNote: 'a test',
  input: z.object({}).strict(),
  output: z.unknown(),
  surfaces: {
    http: { method: 'get', path: '/api/testbar/chat-turn', callerBar: 'chat-turn' },
  },
  invoke: async (_deps, _input, context) => context.chatTurn,
});

const compose = (capability: typeof barred) =>
  composeRegistry([{ name: 'testbar', capabilities: [capability] }], { logger: noopLogger });

describe('compose', () => {
  it('takes the bar on an HTTP surface with no audience and no MCP surface', () => {
    expect(() => compose(barred)).not.toThrow();
  });

  const http = barred.surfaces.http!;
  const own = /"testbar\.chat_turn" has the chat-turn bar/;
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
      /"testbar\.chat_turn" names an owner sentence but not the account-decision bar/,
    ],
    [
      'the person bar’s words',
      { http: { ...http, personCopy: { code: 'operator_only', subject: 'x', agent: 'No.' } } },
      {},
      /"testbar\.chat_turn" names person bar copy but not the person bar/,
    ],
    [
      'an MCP surface',
      { http, mcp: { toolName: 'testbar_chat_turn', servers: ['in-session'] } },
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
  ])('refuses the chat-turn bar with %s', (_name, surfaces, extra, why) => {
    const capability = { ...barred, ...extra, surfaces } as typeof barred;
    expect(() => compose(capability)).toThrow(why);
  });
});

describe('a registry composed without the bar’s reads', () => {
  it('refuses even a live-looking identity with the fixed code, and runs nothing', async () => {
    const registry = compose(barred);
    const identity = {
      agentPath: '/agents/ana',
      displayName: 'Ana',
      createdAt: '2026-11-28T00:00:00.000Z',
      chatId: '3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f',
    };
    await expect(registry.invoke('testbar.chat_turn', {}, { identity })).rejects.toMatchObject({
      payload: { code: 'CHAT_TOKEN_REQUIRED' },
    });
  });
});
