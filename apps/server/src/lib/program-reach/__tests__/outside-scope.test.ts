/**
 * Whose seats bound a caller on the outside `/mcp` server, for each way one can
 * arrive (spec `send-to-an-agent` §8.7, DOR-5325).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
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
