import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { SessionEventStore } from '../../session-event-store.js';

/** A made-up approval ask at `seq`. */
function ask(seq: number, id: string): SessionEvent {
  return {
    type: 'approval_required',
    seq,
    id,
    startedAt: 1_700_000_000_000 + seq,
    remainingMs: 600_000,
    toolName: 'Bash',
    input: '{}',
    hasSuggestions: false,
  } as SessionEvent;
}

function resolved(seq: number, id: string): SessionEvent {
  return { type: 'interaction_resolved', seq, id, resolution: 'approved' } as SessionEvent;
}

function turnEnd(seq: number): SessionEvent {
  return { type: 'turn_end', seq } as SessionEvent;
}

/**
 * The boot read walks each session backwards to its last `turn_end` (DOR-5687),
 * a page at a time. These pin what the walk must still get right.
 */
describe('readUnresolvedInteractions', () => {
  it('finds every open ask past several pages, and none from before the last turn_end', () => {
    const store = new SessionEventStore(createTestDb());
    const events: SessionEvent[] = [];
    let seq = 0;
    for (let i = 0; i < 120; i++) events.push(ask(++seq, `old-${i}`));
    events.push(turnEnd(++seq));
    for (let i = 0; i < 130; i++) events.push(ask(++seq, `open-${i}`));
    events.push(resolved(seq + 1, 'open-7'));
    store.appendTurn('s1', events);

    const open = store.readUnresolvedInteractions();

    expect(open).toHaveLength(129);
    expect(open.map((row) => row.id)).not.toContain('open-7');
    expect(open.some((row) => row.id.startsWith('old-'))).toBe(false);
    expect(open[0]).toMatchObject({ sessionId: 's1', id: 'open-0', kind: 'approval' });
  });

  it('reopens an ask raised again after it was answered, and keeps its newest start', () => {
    const store = new SessionEventStore(createTestDb());
    store.appendTurn('s1', [
      ask(1, 'a'),
      resolved(2, 'a'),
      ask(3, 'a'),
      ask(4, 'b'),
      resolved(5, 'b'),
    ]);

    expect(store.readUnresolvedInteractions()).toEqual([
      { sessionId: 's1', id: 'a', kind: 'approval', startedAt: 1_700_000_000_003 },
    ]);
  });

  it('reads a whole session that never ended a turn, and keeps sessions apart', () => {
    const store = new SessionEventStore(createTestDb());
    store.appendTurn('never-ended', [ask(1, 'shared'), ask(2, 'x')]);
    store.appendTurn('ended', [ask(1, 'shared'), turnEnd(2)]);

    expect(
      store
        .readUnresolvedInteractions()
        .map((row) => `${row.sessionId}:${row.id}`)
        .sort()
    ).toEqual(['never-ended:shared', 'never-ended:x']);
  });
});
