/**
 * A key's reach on the chat doors of §8.7's table (spec `send-to-an-agent`,
 * P47 and P48, DOR-5325): a key with `own` reach reaches its own seated chats
 * and answers every other chat as one that does not exist, never opens a chat
 * by a name it chose, and meets every person-only door as a caller that is not
 * the person. A key with `all` reach, and the person, keep today's answers.
 *
 * The gate runs as the chain runs it, in front of stand-in routes that answer
 * 200, so the gate alone decides. The real stores answer: a test database
 * holds the keys, their rows and the seats.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { programReachGate } from '../program-reach-gate.js';

const OWN_CHAT = '11111111-1111-4111-8111-111111111111';
const OTHER_CHAT = '22222222-2222-4222-8222-222222222222';
const NEW_CHAT = '33333333-3333-4333-8333-333333333333';

/** Every door of §8.7's table but the list, as a request with the chat it names. */
const PERSON_DOORS = [
  ['GET', '/api/events', 403],
  ['GET', `/api/connectors/sessions/${OWN_CHAT}/connections`, 404],
  ['PUT', `/api/connectors/sessions/${OWN_CHAT}/connections/conn-1`, 404],
  ['GET', `/api/direct-chats/by-session/${OWN_CHAT}`, 404],
  ['GET', '/api/approvals/pending', 403],
  ['GET', '/api/approvals/declined-hooks', 403],
  ['POST', '/api/approvals/appr-1/decision', 403],
  ['GET', '/api/rooms/room-1/sessions', 403],
  ['GET', `/api/debug/sessions/${OWN_CHAT}`, 404],
] as const;

/** The seat-checked doors, each asked of a chat. */
const SEAT_DOORS = [
  ['GET', '/messages'],
  ['GET', '/events'],
  ['GET', '/runs'],
  ['POST', '/messages'],
] as const;

afterEach(() => installProgramReach(null));

/** One request through the gate, as the given key (or the person, with none). */
async function call(
  method: string,
  path: string,
  keyId?: string,
  body?: unknown
): Promise<{ status: number; code?: string }> {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    if (keyId) c.set('user', keyUser(keyId));
    if (body !== undefined) c.set('body', body);
    await next();
  });
  app.use(programReachGate);
  app.all('*', (c) => c.json({ ok: true }));
  const res = await app.request(
    path,
    { method },
    {
      incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' }, method },
    }
  );
  if (res.status === 200) return { status: 200 };
  return { status: res.status, code: ((await res.json()) as { code: string }).code };
}

describe('a key with own reach', () => {
  const install = () =>
    installPrograms(
      [{ id: 'key-own', row: { reach: 'own' } }, { id: 'key-unset' }],
      [{ callerKey: 'program:key-own', sessionId: OWN_CHAT }]
    );

  it.each(SEAT_DOORS)('reaches its own chat at %s …%s, and no other', async (method, suffix) => {
    install();
    expect((await call(method, `/api/sessions/${OWN_CHAT}${suffix}`, 'key-own')).status).toBe(200);
    expect(await call(method, `/api/sessions/${OTHER_CHAT}${suffix}`, 'key-own')).toEqual({
      status: 404,
      code: 'session_not_found',
    });
  });

  it('opens no chat by a name it chose, even its own', async () => {
    install();
    for (const chat of [NEW_CHAT, OWN_CHAT]) {
      expect(
        await call('POST', `/api/sessions/${chat}/messages`, 'key-own', { create: true })
      ).toEqual({ status: 404, code: 'session_not_found' });
    }
  });

  it.each(PERSON_DOORS)('meets %s %s as a caller that is not the person', async (m, p, want) => {
    install();
    expect(await call(m, p, 'key-own')).toEqual({
      status: want,
      code: want === 403 ? 'person_only' : 'session_not_found',
    });
  });

  it('is what a key with no row is, so a new key starts closed', async () => {
    install();
    expect((await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, 'key-unset')).status).toBe(
      404
    );
    expect((await call('GET', '/api/events', 'key-unset')).status).toBe(403);
  });
});

describe('a key with all reach, and the person', () => {
  it.each([['key-all'], [undefined]])('keep every door (%s)', async (keyId) => {
    installPrograms([{ id: 'key-all', row: { reach: 'all' } }]);
    for (const [method, suffix] of SEAT_DOORS) {
      expect((await call(method, `/api/sessions/${OTHER_CHAT}${suffix}`, keyId)).status).toBe(200);
    }
    expect(
      (await call('POST', `/api/sessions/${NEW_CHAT}/messages`, keyId, { create: true })).status
    ).toBe(200);
    for (const [method, path] of PERSON_DOORS) {
      expect((await call(method, path, keyId)).status).toBe(200);
    }
  });
});

it('holds a narrowed key from its very next call', async () => {
  const db = installPrograms([{ id: 'key-all', row: { reach: 'all' } }]);
  expect((await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, 'key-all')).status).toBe(200);
  db.$client.prepare("UPDATE program_callers SET reach = 'own' WHERE key_id = 'key-all'").run();
  expect((await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, 'key-all')).status).toBe(404);
});
