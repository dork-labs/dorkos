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
import { ceilingCarrying } from '../turn-marks.js';
import { TEAMMATE_LIMIT, ranUnder } from './teammate-turn.fixture.js';

afterEach(() => resetSessionKeys());

it('finds a teammate’s limit recorded under the id the chat was born with', async () => {
  // Purpose: fails if a wake under the canonical id does not find the older id's teammate turn.
  await ranUnder('chat-born', TEAMMATE_LIMIT);
  linkSessionId('chat-born', 'chat-canonical');
  expect(ceilingForCarryOn('chat-canonical')).toEqual({
    permissionCeiling: TEAMMATE_LIMIT,
    continues: true,
  });
});

it('finds a teammate’s limit recorded under the canonical id from the id the chat was born with', async () => {
  linkSessionId('chat-first', 'chat-renamed');
  await ranUnder('chat-renamed', TEAMMATE_LIMIT);
  expect(ceilingForCarryOn('chat-first')).toEqual({
    permissionCeiling: TEAMMATE_LIMIT,
    continues: true,
  });
});

it('reads only the latest turn: the owner’s own turn after a rename ends the teammate’s chain', async () => {
  // Purpose: fails if a stale teammate turn the rename left under the first id outranks a newer one.
  await ranUnder('chat-old', TEAMMATE_LIMIT);
  linkSessionId('chat-old', 'chat-new');
  await ranUnder('chat-new');
  expect(ceilingForCarryOn('chat-new')).toEqual({ continues: true });
  expect(ceilingForCarryOn('chat-old')).toEqual({ continues: true });
});

it('takes the teammate whose turn ran last, whichever id it ran under', async () => {
  const other = ceilingCarrying({ teammate: [{ roomId: 'room-sales', authorId: 'author-kim' }] })!;
  await ranUnder('chat-a', TEAMMATE_LIMIT);
  linkSessionId('chat-a', 'chat-b');
  await ranUnder('chat-b', other);
  expect(ceilingForCarryOn('chat-a')).toEqual({ permissionCeiling: other, continues: true });
  expect(ceilingForCarryOn('chat-b')).toEqual({ permissionCeiling: other, continues: true });
});
