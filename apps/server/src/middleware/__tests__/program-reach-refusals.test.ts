/**
 * What a key with `own` reach is refused, door by door (spec
 * `send-to-an-agent` §8.7, DOR-5325): the reach gate, the registry's gate, the
 * reader a handler reads as, and a relay send.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  installProgramReach,
  mcpSeatScopeOf,
  seatScopeOf,
} from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import { assertCallerProofs } from '../../services/core/capabilities/trusted-caller.js';
import { relayChatUnseated } from '../../routes/relay-chat-place.js';
import { programReachGate } from '../program-reach-gate.js';

const OWN_CHAT = '11111111-1111-4111-8111-111111111111';
const OTHER_CHAT = '22222222-2222-4222-8222-222222222222';
const CAP = { surfaces: {} } as never;

afterEach(() => installProgramReach(null));

const install = () =>
  installPrograms(
    [{ id: 'key-own', row: { reach: 'own' } }, { id: 'key-none' }],
    [{ callerKey: 'program:key-own', sessionId: OWN_CHAT }]
  );

async function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  agentIdentity?: unknown
) {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set('user', keyUser('key-own'));
    if (agentIdentity) c.set('agentIdentity', agentIdentity as never);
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

const facts = (extra: Record<string, unknown> = {}) =>
  ({ headers: {}, user: keyUser('key-own'), agentIdentity: undefined, ...extra }) as never;

describe('a key with own reach', () => {
  it('meets a chat it holds no seat in as a missing one', async () => {
    install();
    expect(await call('GET', `/api/sessions/${OTHER_CHAT}/messages`)).toBe(404);
  });

  it('is what a key with no program row is', () => {
    install();
    expect(
      seatScopeOf({ headers: {}, user: keyUser('key-none'), agentIdentity: undefined } as never)
    ).toBeDefined();
    expect(mcpSeatScopeOf({ keyId: 'key-none' })).toBeDefined();
  });

  it('keeps its seats beside an agent token that names no agent', async () => {
    install();
    expect(seatScopeOf(facts({ headers: { 'x-dorkos-agent': 'not-a-token' } }))).toBeDefined();
    expect(
      await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, { 'x-dorkos-agent': 'nope' })
    ).toBe(404);
  });

  it.each(['revoked', 'expired'])('keeps its seats beside a %s agent token', async (inactive) => {
    install();
    const identity = { agentId: 'a', agentPath: '/x', inactive };
    expect(
      seatScopeOf(facts({ headers: { 'x-dorkos-agent': 't' }, agentIdentity: identity }))
    ).toBeDefined();
    expect(
      await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, { 'x-dorkos-agent': 't' }, identity)
    ).toBe(404);
  });

  it.each([
    ['GET', '/api/search'],
    ['GET', '/api/tasks/runs'],
    ['GET', '/api/tasks/runs/run-1'],
  ])('meets %s %s as the person’s only', async (method, path) => {
    install();
    expect(await call(method, path)).toBe(403);
  });

  it('reads as a seat reader', () => {
    install();
    const scope = seatScopeOf(facts())!;
    expect(readerFor({ accounts: undefined } as never, { seatScope: scope } as never).kind).toBe(
      'seat'
    );
  });

  // Each answers exactly as its own door answers a chat that does not exist.
  it.each([
    ['audit.transcript_read', { sessionId: OTHER_CHAT }, 'NOT_FOUND'],
    ['sessions.get_chat_activity', { sessionId: OTHER_CHAT }, 'SESSION_NOT_FOUND'],
    ['sessions.get', { id: OTHER_CHAT }, 'SESSION_NOT_FOUND'],
    ['runs.chat_runs', { id: OTHER_CHAT }, 'SESSION_NOT_FOUND'],
    ['diff.pending', { sessionId: OTHER_CHAT }, 'PERSON_ONLY'],
    ['diff.baseline', { cwd: '/any', path: 'a', sessionId: OWN_CHAT }, 'PERSON_ONLY'],
    ['sessions.list_recent', {}, 'PERSON_ONLY'],
    ['sessions.list_pending_interactions', {}, 'PERSON_ONLY'],
    ['audit.running_chats', {}, 'PERSON_ONLY'],
    ['work-graph.agent_chats', {}, 'PERSON_ONLY'],
    ['work-graph.work_item_chats', {}, 'PERSON_ONLY'],
    ['work-graph.chat_tree', { sessionId: OTHER_CHAT }, 'PERSON_ONLY'],
  ])('is refused %s past its seats', (id, input, code) => {
    install();
    const seatScope = seatScopeOf(facts())!;
    expect(() => assertCallerProofs(id, CAP, { seatScope } as never, input)).toThrow();
    try {
      assertCallerProofs(id, CAP, { seatScope } as never, input);
    } catch (err) {
      expect(JSON.stringify(err)).toContain(code);
    }
  });

  it('reads its own chat', () => {
    install();
    const seatScope = seatScopeOf(facts())!;
    expect(() =>
      assertCallerProofs('audit.transcript_read', CAP, { seatScope } as never, {
        sessionId: OWN_CHAT,
      })
    ).not.toThrow();
  });

  it('sends over the relay into its own chat only', () => {
    install();
    expect(
      relayChatUnseated(
        facts(),
        { subject: `relay.agent.claude-code.${OTHER_CHAT}`, payload: { content: 'hi' } },
        undefined
      )
    ).toBe(true);
    expect(
      relayChatUnseated(
        facts(),
        { subject: `relay.agent.claude-code.${OWN_CHAT}`, payload: { content: 'hi' } },
        undefined
      )
    ).toBe(false);
  });
});

describe('the relay bus, for a key with own reach', () => {
  it.each([
    ['GET', '/api/relay/endpoints/relay.agent.ns.agent-1/inbox'],
    ['GET', '/api/relay/dead-letters'],
    ['GET', '/api/relay/dead-letters/groups'],
    ['GET', '/api/relay/messages'],
  ])('is the person’s only: %s %s', async (method, path) => {
    install();
    expect(await call(method, path)).toBe(403);
  });

  it.each([
    'relay.list_dead_letters',
    'relay.group_dead_letters',
    'relay.list_messages',
    'relay.get_message',
  ])('is the person’s only: %s', (id) => {
    install();
    const seatScope = seatScopeOf(facts())!;
    expect(() => assertCallerProofs(id, CAP, { seatScope } as never, {})).toThrow();
  });
});

describe('a capability handler and the person-only domains, for a key with own reach', () => {
  it('reads as the seat reader inside a handler', async () => {
    install();
    const { surfaceContext } = await import('../../services/core/capabilities/context/surface.js');
    const seatScope = seatScopeOf(facts())!;
    const handlerContext = surfaceContext({ seatScope } as never);
    expect(readerFor({ accounts: undefined } as never, handlerContext as never).kind).toBe('seat');
  });

  it('checks sessions.get_chat_activity on the chat its handler reads', () => {
    install();
    const seatScope = seatScopeOf(facts())!;
    expect(() =>
      assertCallerProofs('sessions.get_chat_activity', CAP, { seatScope } as never, {
        id: OTHER_CHAT,
        sessionId: OWN_CHAT,
      })
    ).toThrow();
  });

  it.each([
    'rooms.read_history',
    'rooms.search_history',
    'rooms.search_member_rooms',
    'rooms.list_threads',
    'tasks.get_run_history',
  ])('is refused %s', (id) => {
    install();
    const seatScope = seatScopeOf(facts())!;
    expect(() => assertCallerProofs(id, CAP, { seatScope } as never, { roomId: 'r' })).toThrow();
  });

  it('meets a room’s history as the person’s only', async () => {
    install();
    expect(await call('GET', '/api/rooms/room-1/history')).toBe(403);
  });
});
