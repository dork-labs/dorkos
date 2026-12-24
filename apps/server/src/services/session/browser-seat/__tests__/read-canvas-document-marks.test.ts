/**
 * Where `read_canvas_document`'s words came from (fewer-asks §6), as the inner
 * read names it (spec `computer-side-starts-alone` §5.11). A read that names no
 * source is not taken as clean: it marks as a DorkOS tool's read would. The
 * port's door is a fake at its edge; the read itself is real.
 */
import { describe, expect, it } from 'vitest';
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { readSessionCanvasDocument } from '../read-canvas-document.js';

const READ_MARK = Symbol.for('dorkos.readMark');

/** An inner read answering one json document, with the read mark it names, or none. */
function doorAnswering(readMark?: unknown) {
  return async (): Promise<ToolsPortOutcome> => ({
    ok: true,
    output: {
      kind: 'document',
      tree: null,
      ...(readMark !== undefined ? { readMark } : {}),
      document: {
        id: 'doc-1',
        contentType: 'json',
        content: { type: 'json', data: { a: 1 } },
        title: 'Data',
        authorId: 'agent',
        pinned: false,
        openedAt: 1,
        lastTouchedAt: 1,
      },
    } as never,
  });
}

/** The read mark an answer carries. */
const markOf = (answer: unknown) => (answer as Record<symbol, unknown>)[READ_MARK];

describe('read_canvas_document’s read mark', () => {
  it('hands on the source the inner read names, and null when it says the words are clean', async () => {
    const source = { kind: 'web', tool: 'WebFetch' };
    const named = await readSessionCanvasDocument('doc-1', {
      sessionId: 'chat-1',
      subCall: doorAnswering(source),
    });
    expect(markOf(named)).toEqual(source);
    const clean = await readSessionCanvasDocument('doc-1', {
      sessionId: 'chat-1',
      subCall: doorAnswering(null),
    });
    expect(markOf(clean)).toBeNull();
  });

  it('marks as a DorkOS tool’s read when the inner read names no source at all', async () => {
    const answer = await readSessionCanvasDocument('doc-1', {
      sessionId: 'chat-1',
      subCall: doorAnswering(),
    });
    expect(markOf(answer)).toEqual({ kind: 'dorkos-tool', tool: 'ui.read_canvas_document' });
  });
});
