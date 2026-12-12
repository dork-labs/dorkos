import { describe, it, expect } from 'vitest';

import { baseEntries, type Journal } from '../journal';

/** A journal of the given tags. */
function journal(...tags: string[]): Journal {
  return { entries: tags.map((tag, idx) => ({ idx, when: idx + 1, tag })) };
}

describe('baseEntries', () => {
  it('applies exactly what the base release shipped', () => {
    const { applied, fallback } = baseEntries(journal('a', 'b', 'c'), journal('a', 'b'));
    expect(applied.map((entry) => entry.tag)).toEqual(['a', 'b']);
    expect(fallback).toBe(false);
  });

  it('leaves the newest pending when the head adds none, so an update still runs', () => {
    const { applied, fallback } = baseEntries(journal('a', 'b'), journal('a', 'b'));
    expect(applied.map((entry) => entry.tag)).toEqual(['a']);
    expect(fallback).toBe(true);
  });

  it('refuses a base whose migrations the head changed', () => {
    expect(() => baseEntries(journal('a', 'x', 'c'), journal('a', 'b'))).toThrow(/append-only/);
  });
});
