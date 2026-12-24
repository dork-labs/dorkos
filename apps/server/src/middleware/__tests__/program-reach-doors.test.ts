/**
 * A key with `own` reach on the doors past the path table (spec
 * `send-to-an-agent` §8.7, DOR-5325): an agent header beside it never moves it
 * off its seats unless the token named a live agent, the lists of every chat
 * are the person's only, and every capability door (its REST path, `/invoke`
 * and `/mcp`) reads chats through the registry's gate and the caller's reader.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  installProgramReach,
  mcpSeatScopeOf,
  seatScopeOf,
} from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import {
  canReadSession,
  readableSessionIds,
} from '../../services/record/audit/session-visibility.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { programReachGate } from '../program-reach-gate.js';

const OWN_CHAT = '11111111-1111-4111-8111-111111111111';
const OTHER_CHAT = '22222222-2222-4222-8222-222222222222';
const KEY = 'program:key-own';
const scope = () => mcpSeatScopeOf({ keyId: 'key-own' })!;

afterEach(() => installProgramReach(null));

const install = () =>
  installPrograms(
    [{ id: 'key-own', row: { reach: 'own' } }],
    [{ callerKey: KEY, sessionId: OWN_CHAT }]
  );

async function call(method: string, path: string, headers: Record<string, string> = {}) {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set('user', keyUser('key-own'));
    await next();
  });
  app.use(programReachGate);
  app.all('*', (c) => c.json({ ok: true }));
  const res = await app.request(
    path,
    { method, headers },
    {
      incoming: {
        headers: { host: 'localhost', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
        method,
      },
    }
  );
  return res.status;
}

describe('an agent header beside a key with own reach', () => {
  const facts = (agentIdentity?: object) => ({
    headers: { 'x-dorkos-agent': 'a-token' },
    user: keyUser('key-own'),
    agentIdentity,
  });

  it('keeps the key on its seats unless the token named a live agent', async () => {
    install();
    expect(seatScopeOf(facts() as never)?.callerKey).toBe(KEY);
    expect(seatScopeOf(facts({ agentPath: '/a', inactive: 'revoked' }) as never)?.callerKey).toBe(
      KEY
    );
    expect(seatScopeOf(facts({ agentPath: '/a' }) as never)).toBeUndefined();
    // On `/mcp`, a peer is always bound, and a key with own reach too.
    expect(mcpSeatScopeOf({ peer: 'local-token' })?.callerKey).toBe('peer:local-token');
    expect(scope().callerKey).toBe(KEY);
    expect(
      await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, { 'x-dorkos-agent': 'nope' })
    ).toBe(404);
  });
});

describe('the lists of every chat', () => {
  it.each(['/api/search', '/api/tasks/runs', `/api/tasks/runs/run-1`])(
    'are the person’s only: GET %s',
    async (path) => {
      install();
      expect(await call('GET', path)).toBe(403);
    }
  );
});

describe('the reader a seat-bound call reads chats as', () => {
  it('reads only the chats seated under it, whatever their class', () => {
    install();
    const reader = readerFor({}, { seatScope: scope() });
    expect(reader.kind).toBe('seat');
    expect(readableSessionIds(reader, [OWN_CHAT, OTHER_CHAT])).toEqual(new Set([OWN_CHAT]));
    expect(canReadSession(reader, 'space')).toBe(false);
  });
});

describe('a chat capability on every door', () => {
  const ran: string[] = [];
  const capability = (id: `${string}.${string}`) =>
    defineCapability({
      id,
      title: id,
      description: 'A test chat read.',
      tier: 'observe',
      area: null,
      areaNote: 'a test',
      input: z.object({ sessionId: z.string().optional() }),
      output: z.unknown(),
      surfaces: {},
      invoke: async () => void ran.push(id),
    });
  const registry = composeRegistry(
    [
      {
        name: 'audit',
        capabilities: [capability('audit.transcript_read'), capability('audit.running_chats')],
      },
    ],
    { logger: noopLogger }
  );

  it('reads its own chat, answers any other as missing, and refuses a person-only one', async () => {
    install();
    const seat = { seatScope: scope() };
    await registry.invoke('audit.transcript_read', { sessionId: OWN_CHAT }, seat);
    await expect(
      registry.invoke('audit.transcript_read', { sessionId: OTHER_CHAT }, seat)
    ).rejects.toMatchObject({ payload: { code: 'NOT_FOUND' } });
    await expect(registry.invoke('audit.running_chats', {}, seat)).rejects.toMatchObject({
      payload: { code: 'person_only' },
    });
    // Without a seat scope (the person, a key with all reach), nothing here holds it.
    await registry.invoke('audit.running_chats', {}, {});
    expect(ran).toEqual(['audit.transcript_read', 'audit.running_chats']);
  });
});
