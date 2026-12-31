import { describe, expect, it } from 'vitest';
import { wordsGoAsTyped, type MessageSender } from '../message-words.js';

const ACT = { asks: 'when-risky', reach: 'edit' } as const;

describe('wordsGoAsTyped', () => {
  it.each<[string, MessageSender, boolean]>([
    ['the owner', {}, true],
    ['a key at Full', { wordsFrom: 'program', carriedMarks: { outsider: true } }, true],
    ['another of the owner’s agents', { permissionCeiling: [ACT] }, true],
    ['a key below Full autonomy', { permissionCeiling: [{ ...ACT, byKey: true }] }, false],
    [
      'a key below Full autonomy, by its own key',
      { wordsFrom: 'program', permissionCeiling: [{ ...ACT, byKey: true }] },
      false,
    ],
    [
      'a key at Full from a device that may not run agents',
      { wordsFrom: 'program', permissionCeiling: ['runtime-default'] },
      false,
    ],
    ['a device that may not run agents', { permissionCeiling: 'runtime-default' }, false],
    ['a caller nobody vouches for', { permissionCeiling: [] }, false],
    ['work carried on from an outsider', { carriedMarks: { outsider: true } }, false],
    ['an agent at a marked level', { permissionCeiling: [{ ...ACT, outsider: true }] }, false],
    ['a mini app, or a watcher’s wake', { wordsFrom: 'outside' }, false],
    ['a room post its owner didn’t write', { roomTurn: { untrustedText: true } }, false],
  ])('%s', (_who, sender, asTyped) => {
    expect(wordsGoAsTyped(sender)).toBe(asTyped);
  });
});
