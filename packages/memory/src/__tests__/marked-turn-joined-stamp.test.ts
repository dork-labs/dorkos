/**
 * A marked turn and a joined stamp (Security S2): a note a tidy merged keeps
 * every source, so one clean source among outsider ones must keep the note held.
 */
import { describe, expect, it } from 'vitest';

import { MemoryHeldError } from '@dorkos/shared/memory-tidy';

import { applyMemoryOp } from '../ops.js';
import { looksLikeStamp, parseNoteLine } from '../stamps.js';

const OUTSIDE = "while reading words DorkOS can't vouch for";
const MIXED = `- the widget vendor ships on Mondays (noted in #a, 2026-10-01; noted in a direct chat, ${OUTSIDE}, 2026-10-02)`;
const ALL_OUTSIDE = `- the gadget vendor ships on Tuesdays (noted in #a, ${OUTSIDE}, 2026-10-01; noted in a direct chat, ${OUTSIDE}, 2026-10-02)`;

function memory(): string {
  return ['## Notes', '', MIXED, ALL_OUTSIDE, ''].join('\n');
}

/** Run `fn` and return the error it throws. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

describe('a marked turn on a joined stamp', () => {
  it('reads one clean source among outsider ones as outsider but not all-outsider', () => {
    expect(parseNoteLine(MIXED)).toMatchObject({ outsider: true, allOutsider: false });
    expect(parseNoteLine(ALL_OUTSIDE)).toMatchObject({ outsider: true, allOutsider: true });
  });

  it.each([
    ['remove', { action: 'remove' as const, oldText: 'widget vendor ships' }],
    [
      'shorten',
      {
        action: 'replace' as const,
        oldText: 'the widget vendor ships on Mondays',
        text: 'vendor ships Mondays',
      },
    ],
  ])('may not %s a note with one clean source', (_label, op) => {
    const err = thrown(() => applyMemoryOp(memory(), { ...op, markedTurn: true }));

    expect(err).toBeInstanceOf(MemoryHeldError);
    expect((err as MemoryHeldError).kind).toBe('clean-note');
  });

  it('may remove a note whose every source is outsider', () => {
    const next = applyMemoryOp(memory(), {
      action: 'remove',
      oldText: 'gadget vendor ships',
      markedTurn: true,
    });

    expect(next).not.toContain('gadget vendor');
    expect(next).toContain(MIXED);
  });

  it('may shorten a note whose every source is outsider, keeping the joined stamp', () => {
    const next = applyMemoryOp(memory(), {
      action: 'replace',
      oldText: 'the gadget vendor ships on Tuesdays',
      text: 'vendor ships Tuesdays',
      markedTurn: true,
    });

    expect(next).toContain(
      `- vendor ships Tuesdays (noted in #a, ${OUTSIDE}, 2026-10-01; noted in a direct chat, ${OUTSIDE}, 2026-10-02)\n`
    );
  });
});

describe('looksLikeStamp', () => {
  it('catches a joined-stamp tail with no opening bracket', () => {
    expect(looksLikeStamp('x; noted in #a, 2026-01-01')).toBe(true);
  });

  it('control: plain words are not a stamp', () => {
    expect(looksLikeStamp('the vendor noted that in a meeting')).toBe(false);
  });
});
