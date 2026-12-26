import { describe, it, expect } from 'vitest';
import { format } from 'prettier';
import { stringifyForPrettier } from '../prettier-json.js';

/** The text, after checking prettier would leave it alone and no value changed. */
async function written(value: unknown): Promise<string> {
  const text = stringifyForPrettier(value);
  expect(await format(text, { parser: 'json' })).toBe(text);
  // As text, so a changed key order fails too.
  expect(JSON.stringify(JSON.parse(text))).toBe(JSON.stringify(value));
  return text;
}

describe('stringifyForPrettier', () => {
  it('keeps a short list on one line', async () => {
    expect(await written({ a: ['x', 'y'], b: 1 })).toBe('{\n  "a": ["x", "y"],\n  "b": 1\n}\n');
  });

  // Every length around the 80th column, with and without the comma that takes
  // one more, and one and two levels in.
  it.each(Array.from({ length: 18 }, (_, i) => 50 + i))(
    'wraps where prettier does, with an item of %i characters',
    async (length) => {
      const list = ['x'.repeat(length), 'y'];
      await written({ list });
      await written({ list, after: true });
      await written({ servers: [{ list }, { list, after: true }] });
    }
  );

  it.each([
    ['nothing in it', []],
    ['one empty text', ['']],
    ['quotes and backslashes', ['say "hi"', 'C:\\tools\\', '\\"']],
    ['brackets and commas', ['[', ']', '],', '", "', '{', 'a [b]']],
    ['line breaks and tabs', ['one\ntwo', '\t', '\u2028', '\u0001']],
    ['the shape of an indented item', ['\n    "x",\n  ]']],
  ])('writes a list with %s', async (_case, list) => {
    await written({ list });
    await written({ text: 'ends in [', list, nested: { list } });
  });

  it.each([
    ...['漢', 'é', 'e\u0301', '한', 'Ａ', '—', 'ที่', 'हिन्दी', 'שָׁ', 'か\u3099'],
    // Emoji: plain, with a variation selector or without, a skin tone, a flag, a family, a keycap.
    ...['🚀', '⚠️', '⚠', '✌', '❤️', '👍🏽', '🇫🇷', '👨‍👩‍👧', '1️⃣'],
  ])('measures %s the way prettier does', async (character) => {
    for (let filler = 20; filler <= 70; filler++) {
      await written({ list: [character.repeat(4), 'x'.repeat(filler)], after: true });
    }
  });

  it('leaves everything that is not a list of text as it was', async () => {
    const value = {
      empty: {},
      none: null,
      deep: { list: [{ a: 1 }, { b: ['x'], c: [] }] },
      '"odd" [': 'key',
    };
    await written(value);
  });
});
