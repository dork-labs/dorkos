/**
 * The decision behind the SDK `origin` (Security's ruling, 2026-12-23), on its own inputs, and the
 * held prompt carrying it to the CLI. How a launch reads the marks that feed it is pinned through
 * the real launch in `message-sender-command-dispatch.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { createHeldUserPrompt } from '../../../sdk/sdk-utils.js';
import { messageOriginOf, OUTSIDE_WORDS_ORIGIN } from '../message-origin.js';

const room = { roomId: 'room-a', authorId: 'seat-1', turnId: 't1' };

describe('messageOriginOf', () => {
  it('labels a marked turn, a room post somebody else wrote, and words from outside', () => {
    expect(messageOriginOf(true, undefined)).toEqual({ kind: 'channel', server: 'dorkos' });
    expect(messageOriginOf(false, { roomTurn: { ...room, untrustedText: true } })).toBe(
      OUTSIDE_WORDS_ORIGIN
    );
    expect(messageOriginOf(false, { wordsFrom: 'outside' })).toBe(OUTSIDE_WORDS_ORIGIN);
  });

  it('leaves the owner’s words and an unmarked agent’s message unlabelled', () => {
    expect(messageOriginOf(false, undefined)).toBeUndefined();
    expect(
      messageOriginOf(false, { turnStarter: 'agent-message', roomTurn: room })
    ).toBeUndefined();
  });
});

describe('the held prompt', () => {
  it('sends the origin on the opening message and on a pushed one, and none when unset', async () => {
    const held = createHeldUserPrompt('first', 'm1', undefined, OUTSIDE_WORDS_ORIGIN);
    expect((await held.prompt.next()).value).toMatchObject({ origin: OUTSIDE_WORDS_ORIGIN });
    held.push('second', 'm2');
    expect((await held.prompt.next()).value).not.toHaveProperty('origin');
    held.push('third', 'm3', undefined, OUTSIDE_WORDS_ORIGIN);
    expect((await held.prompt.next()).value).toMatchObject({ origin: OUTSIDE_WORDS_ORIGIN });
    held.close();
  });
});
