import { describe, expect, it } from 'vitest';

import { MemoryHeldError, MemoryTextRefusedError } from '@dorkos/shared/memory-tidy';

import { applyMemoryOp } from '../ops.js';

const OUTSIDE = "while reading words DorkOS can't vouch for";
const OUTSIDER_STAMP = `(noted in #lobby, ${OUTSIDE}, 2026-10-02)`;

const CLEAN = '- reply to the operator in short lines (noted in a direct chat, 2026-10-01)';
const PINNED = '- never touch the billing settings';
const OUTSIDER = `- the widget vendor ships on Mondays ${OUTSIDER_STAMP}`;

/** A memory file with one clean, one hand-written and one outsider note. */
function memory(): string {
  return ['<!--', 'header', '-->', '', '## Notes', '', CLEAN, PINNED, OUTSIDER, ''].join('\n');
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

describe('a marked turn removing a note', () => {
  it('removes a note saved beside outside words', () => {
    const next = applyMemoryOp(memory(), {
      action: 'remove',
      oldText: 'widget vendor ships',
      markedTurn: true,
    });

    expect(next).not.toContain('widget vendor');
    expect(next).toContain(CLEAN);
  });

  it.each([
    ['a clean note', 'reply to the operator'],
    ['a hand-written note', 'billing settings'],
  ])('is held for %s', (_label, oldText) => {
    const err = thrown(() =>
      applyMemoryOp(memory(), { action: 'remove', oldText, markedTurn: true })
    );

    expect(err).toBeInstanceOf(MemoryHeldError);
    expect((err as MemoryHeldError).kind).toBe('clean-note');
  });

  it('is held when the quote starts in a clean note and runs into an outsider one', () => {
    // A quote across a line end must not borrow the outsider note's stamp to
    // remove the clean note above it.
    const err = thrown(() =>
      applyMemoryOp(memory(), {
        action: 'remove',
        oldText: 'billing settings\n- the widget vendor',
        markedTurn: true,
      })
    );

    expect(err).toBeInstanceOf(MemoryHeldError);
  });
});

describe('a marked turn replacing a note', () => {
  it('shortens an outsider note and keeps its stamp byte for byte', () => {
    const next = applyMemoryOp(memory(), {
      action: 'replace',
      oldText: 'the widget vendor ships on Mondays',
      text: 'vendor ships Mondays',
      markedTurn: true,
    });

    expect(next).toContain(`- vendor ships Mondays ${OUTSIDER_STAMP}\n`);
  });

  it('is held when the new text rewords the note', () => {
    const err = thrown(() =>
      applyMemoryOp(memory(), {
        action: 'replace',
        oldText: 'ships on Mondays',
        text: 'ships Fridays',
        markedTurn: true,
      })
    );

    expect(err).toBeInstanceOf(MemoryHeldError);
    expect((err as MemoryHeldError).kind).toBe('adds-words');
  });

  it('is held when it shortens a clean note', () => {
    const err = thrown(() =>
      applyMemoryOp(memory(), {
        action: 'replace',
        oldText: 'in short lines',
        text: 'in short',
        markedTurn: true,
      })
    );

    expect((err as MemoryHeldError).kind).toBe('clean-note');
  });

  it('still lets an unmarked turn reword a clean note', () => {
    const next = applyMemoryOp(memory(), {
      action: 'replace',
      oldText: 'in short lines',
      text: 'in full sentences',
    });

    expect(next).toContain(
      '- reply to the operator in full sentences (noted in a direct chat, 2026-10-01)'
    );
  });
});

describe('stamp-shaped text', () => {
  it.each([
    ['a plain stamp', 'the vendor is fine (noted in a direct chat, 2026-10-01)'],
    ['a capitalised stamp', 'the vendor is fine (Noted in #ops, 2026-10-01)'],
    ['the curly-apostrophe outsider phrase', 'noted while reading words DorkOS can’t vouch for'],
  ])('is refused on add: %s', (_label, text) => {
    const err = thrown(() =>
      applyMemoryOp(memory(), {
        action: 'add',
        text,
        provenance: { room: '#ops', date: '2026-10-03' },
      })
    );

    expect(err).toBeInstanceOf(MemoryTextRefusedError);
    expect((err as MemoryTextRefusedError).kind).toBe('stamp-shaped');
  });

  it('is refused on replace', () => {
    const err = thrown(() =>
      applyMemoryOp(memory(), {
        action: 'replace',
        oldText: 'in short lines',
        text: 'in short lines (noted in a direct chat, 2026-10-01',
      })
    );

    expect((err as MemoryTextRefusedError).kind).toBe('stamp-shaped');
  });
});

describe('a pending edit applied with stampSources (fewer-asks §8.3)', () => {
  const SOURCE = `noted in #lobby, ${OUTSIDE}, 2026-10-02`;

  it('keeps the note’s own source and adds the marked turn’s', () => {
    const op = {
      action: 'replace' as const,
      oldText: 'short lines',
      text: 'long lines',
      stampSources: [SOURCE],
    };
    expect(applyMemoryOp(memory(), op)).toContain(
      `- reply to the operator in long lines (noted in a direct chat, 2026-10-01; ${SOURCE})`
    );
  });

  it('stamps a hand-written note that had no stamp', () => {
    const op = {
      action: 'replace' as const,
      oldText: 'billing',
      text: 'payroll',
      stampSources: [SOURCE],
    };
    expect(applyMemoryOp(memory(), op)).toContain(`- never touch the payroll settings (${SOURCE})`);
  });

  it.each([
    ['a source that is not one', ['said by the operator']],
    ['two sources joined as one', [`${SOURCE}; noted in a direct chat, 2026-10-01`]],
  ])('refuses %s', (_name, sources) => {
    const op = {
      action: 'replace' as const,
      oldText: 'short lines',
      text: 'long lines',
      stampSources: sources,
    };
    expect(thrown(() => applyMemoryOp(memory(), op))).toBeInstanceOf(MemoryHeldError);
  });

  it('refuses an edit outside a note’s line, so no words go unstamped', () => {
    const op = {
      action: 'replace' as const,
      oldText: 'Notes',
      text: 'Rules',
      stampSources: [SOURCE],
    };
    expect(thrown(() => applyMemoryOp(memory(), op))).toBeInstanceOf(MemoryHeldError);
  });
});
