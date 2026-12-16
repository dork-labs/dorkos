import { describe, expect, it } from 'vitest';

import { isDeletionOnly, looksLikeStamp, parseNoteLine, renderStamp } from '../stamps.js';

const OUTSIDE = "while reading words DorkOS can't vouch for";

/** Characters a reader can't tell from a plain space, or can't see at all. */
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const FULL_WIDTH_OPEN = String.fromCharCode(0xff08);
const FULL_WIDTH_CLOSE = String.fromCharCode(0xff09);
const EN_DASH = String.fromCharCode(0x2013);

describe('parseNoteLine', () => {
  it('splits a single-source stamp off the words', () => {
    expect(parseNoteLine('- deploys go out on Tuesdays (noted in #ops, 2026-10-18)')).toEqual({
      body: 'deploys go out on Tuesdays',
      sources: ['noted in #ops, 2026-10-18'],
      outsider: false,
      allOutsider: false,
    });
  });

  it('reads a merged stamp and marks it outsider when any one source is', () => {
    const parsed = parseNoteLine(
      `- the build cache lives in /tmp (noted in #a, 2026-10-18; noted in a direct chat, ${OUTSIDE}, 2026-10-21)`
    );

    expect(parsed).toEqual({
      body: 'the build cache lives in /tmp',
      sources: ['noted in #a, 2026-10-18', `noted in a direct chat, ${OUTSIDE}, 2026-10-21`],
      outsider: true,
      allOutsider: false,
    });
  });

  it('reads a migrated stamp', () => {
    const parsed = parseNoteLine('- prefers tabs (migrated from Claude Code memory, 2026-09-01)');

    expect(parsed?.body).toBe('prefers tabs');
    expect(parsed?.sources).toEqual(['migrated from Claude Code memory, 2026-09-01']);
    expect(parsed?.outsider).toBe(false);
  });

  it('leaves brackets in the words in the body and takes only the trailing stamp', () => {
    const parsed = parseNoteLine('- press the (blue) button twice (noted in #ops, 2026-10-18)');

    expect(parsed?.body).toBe('press the (blue) button twice');
    expect(parsed?.sources).toEqual(['noted in #ops, 2026-10-18']);
  });

  it('does not take a trailing bracket that is not a stamp', () => {
    expect(parseNoteLine('- press the button (the blue one)')).toEqual({
      body: 'press the button (the blue one)',
      sources: [],
      outsider: false,
      allOutsider: false,
    });
  });

  it('treats a hand-written note as unstamped', () => {
    expect(parseNoteLine('- always reply in plain words')).toEqual({
      body: 'always reply in plain words',
      sources: [],
      outsider: false,
      allOutsider: false,
    });
  });

  it('does not read the outsider phrase in the words as an outsider stamp', () => {
    const parsed = parseNoteLine(`- a note mentioning ${OUTSIDE} (noted in #ops, 2026-10-18)`);

    expect(parsed?.outsider).toBe(false);
  });

  it('returns null for a line that is not a bullet', () => {
    expect(parseNoteLine('## Notes')).toBeNull();
    expect(parseNoteLine('')).toBeNull();
  });
});

describe('renderStamp', () => {
  it('joins sources in order and keeps each one once', () => {
    expect(
      renderStamp(['noted in #a, 2026-10-18', 'noted in #b, 2026-10-19', 'noted in #a, 2026-10-18'])
    ).toBe('(noted in #a, 2026-10-18; noted in #b, 2026-10-19)');
  });

  it('round-trips through parseNoteLine', () => {
    const sources = ['noted in #a, 2026-10-18', `noted in #b, ${OUTSIDE}, 2026-10-19`];

    expect(parseNoteLine(`- words ${renderStamp(sources)}`)?.sources).toEqual(sources);
  });
});

describe('looksLikeStamp', () => {
  it.each([
    ['a capitalised stamp', 'fine (Noted in #ops, 2026-10-18)'],
    ['a stamp with space after the bracket', 'fine ( noted in a direct chat, 2026-10-18)'],
    [
      'the outsider phrase with a curly apostrophe',
      'said while reading words DorkOS can’t vouch for',
    ],
    ['the outsider phrase with a straight apostrophe', `said ${OUTSIDE}`],
    ['a migrated stamp', 'old (migrated from Claude Code memory, 2026-09-01)'],
    ['a no-break space inside the words', `fine (noted${NO_BREAK_SPACE}in #ops, 2026-10-18)`],
    ['an ideographic space after the bracket', `fine (${IDEOGRAPHIC_SPACE}noted in #ops)`],
    ['a full-width bracket', `fine ${FULL_WIDTH_OPEN}noted in #ops${FULL_WIDTH_CLOSE}`],
    ['a square bracket', 'fine [noted in #ops]'],
    ['a joined source after a comma', 'fine, noted in #ops'],
    ['a source split by an invisible character', `fine (noted${ZERO_WIDTH_SPACE} in #ops)`],
    ['a dated source with no bracket at all', 'fine noted in #ops, 2026-10-18'],
    ['a dated source with look-alike dashes', `fine NOTED IN #ops on 2026${EN_DASH}10${EN_DASH}18`],
    ['the outsider phrase in capitals', "said WHILE READING WORDS DORKOS CAN'T VOUCH FOR"],
    [
      'the outsider phrase with a no-break space',
      `said while${NO_BREAK_SPACE}reading words DorkOS can’t vouch for`,
    ],
  ])('catches %s', (_label, text) => {
    expect(looksLikeStamp(text)).toBe(true);
  });

  it.each([
    ['ordinary prose using the words', 'as noted in the ADR, we ship on Tuesdays'],
    ['the same prose with a no-break space', `as noted${NO_BREAK_SPACE}in the ADR`],
    ['a bracket that is not a stamp', 'press the (blue) button'],
  ])('lets %s through', (_label, text) => {
    expect(looksLikeStamp(text)).toBe(false);
  });
});

describe('isDeletionOnly', () => {
  it('is true when characters were only taken out', () => {
    expect(isDeletionOnly('deploys go out on Tuesdays', 'deploys on Tuesdays')).toBe(true);
    expect(isDeletionOnly('abcdef', 'adf')).toBe(true);
  });

  it('is false for the same text', () => {
    expect(isDeletionOnly('same words', 'same words')).toBe(false);
  });

  it('is false when a character was added, even if the result is shorter', () => {
    expect(isDeletionOnly('deploys on Tuesdays', 'deploys on Fridays')).toBe(false);
    expect(isDeletionOnly('abcd', 'abx')).toBe(false);
  });

  it('is false when characters were reordered', () => {
    expect(isDeletionOnly('abcd', 'dcb')).toBe(false);
    expect(isDeletionOnly('never deploy on Fridays', 'deploy never Fridays')).toBe(false);
  });
});
