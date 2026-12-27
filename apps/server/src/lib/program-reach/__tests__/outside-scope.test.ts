/**
 * Whose seats bound a caller on the outside `/mcp` server, for each way one can
 * arrive (spec `send-to-an-agent` §8.7, DOR-5325).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CHAT_CAPABILITIES, type ChatCapabilityAnswer } from '../chat-doors.js';
import { installProgramReach, outsideSeatScopeOf } from '../program-reach.js';
import { installPrograms } from './program-fixture.js';

beforeEach(() => {
  installPrograms([
    { id: 'key-all', row: { reach: 'all' } },
    { id: 'key-own', row: { reach: 'own' } },
  ]);
});
afterEach(() => installProgramReach(null));

const key = (credentialId?: string) => ({ user: { credential: 'api-key', credentialId } });

it.each([
  ['no token', {}, 'peer:local-token'],
  ['a key with no record id', key(), 'peer:local-token'],
  ['an agent that is switched off', { identity: { inactive: 'revoked' } }, 'peer:local-token'],
  ['the override key', { peer: 'override-key' }, 'peer:override-key'],
  ['a key with own reach', key('key-own'), 'program:key-own'],
  ['a key with all reach', key('key-all'), undefined],
  ['a signed-in person', { user: { credential: 'cookie' } }, undefined],
  ['a live agent', { identity: {} }, undefined],
] as const)('binds %s to the right seats', (_who, caller, scope) => {
  expect(outsideSeatScopeOf(caller)?.callerKey).toBe(scope);
});

it('treats a message that opens a chat by a chosen name as one to a missing chat', () => {
  installPrograms(
    [{ id: 'key-own', row: { reach: 'own' } }],
    [{ callerKey: 'program:key-own', sessionId: 'chat-seated' }]
  );
  const rows = CHAT_CAPABILITIES as Record<string, ChatCapabilityAnswer>;
  rows['testchat.send'] = { seat: 'id', mayOpenChat: true };
  rows['testchat.read'] = { seat: 'id' };
  try {
    const scope = outsideSeatScopeOf(key('key-own'))!;
    const send = (input: object) => scope.refusal('testchat.send', input);
    const missing = send({ id: 'chat-new' });
    expect(missing).toMatchObject({ code: 'SESSION_NOT_FOUND' });
    // Seated or not, asking to open it is refused; only `true` asks, as on the REST path.
    expect(send({ id: 'chat-seated', create: true })).toEqual(missing);
    expect(send({ id: 'chat-new', create: true })).toEqual(missing);
    expect(send({ id: 'chat-seated' })).toBeUndefined();
    expect(send({ id: 'chat-seated', create: 'true' })).toBeUndefined();
    expect(scope.refusal('testchat.read', { id: 'chat-seated', create: true })).toBeUndefined();
  } finally {
    delete rows['testchat.send'];
    delete rows['testchat.read'];
  }
});
