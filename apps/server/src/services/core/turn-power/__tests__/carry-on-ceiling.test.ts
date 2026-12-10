/**
 * A wake finds the teammate's limit of a chat's latest turn by any id the chat answers to
 * (`carry-on-ceiling.ts`): the id it was born with, or the canonical one its runtime gave it.
 */
import { afterEach, expect, it } from 'vitest';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../session/resolution/session-key-registry.js';
import { ceilingForCarryOn } from '../carry-on-ceiling.js';
import { TEAMMATE_LIMIT, ranUnder } from './teammate-turn.fixture.js';

afterEach(() => resetSessionKeys());

it('finds a teammate’s limit recorded under the id the chat was born with', async () => {
  // Purpose (Security): fails if a wake under the canonical id misses the older id's teammate turn.
  await ranUnder('chat-born', TEAMMATE_LIMIT);
  linkSessionId('chat-born', 'chat-canonical');
  expect(ceilingForCarryOn('chat-canonical')).toEqual({ permissionCeiling: TEAMMATE_LIMIT });
});

it('finds a teammate’s limit recorded under the canonical id from the id the chat was born with', async () => {
  linkSessionId('chat-first', 'chat-renamed');
  await ranUnder('chat-renamed', TEAMMATE_LIMIT);
  expect(ceilingForCarryOn('chat-first')).toEqual({ permissionCeiling: TEAMMATE_LIMIT });
});
