import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { or, sessionEvents, sql, type Db } from '@dorkos/db';
import { isBlockingInteractionEvent, type SessionEvent } from '@dorkos/shared/session-stream';
import { SessionEventStore } from '../../session-event-store.js';
import { parsePayload } from '../../replay/session-event-row.js';
import type { UnresolvedInteractionRow } from '../unresolved-interactions.js';

const KIND = {
  approval_required: 'approval',
  question_prompt: 'question',
  elicitation_prompt: 'elicitation',
} as const;

/**
 * The pre-#5535 implementation of `readUnresolvedInteractions`, kept verbatim
 * as an oracle: one forward `LIKE` scan over every row, grouped by session.
 * The tail read that replaced it (DOR-5687) must find exactly the same asks.
 */
function oracleUnresolvedInteractions(db: Db): UnresolvedInteractionRow[] {
  const rows = db
    .select()
    .from(sessionEvents)
    .where(
      or(
        sql`${sessionEvents.payload} LIKE '%"type":"approval_required"%'`,
        sql`${sessionEvents.payload} LIKE '%"type":"question_prompt"%'`,
        sql`${sessionEvents.payload} LIKE '%"type":"elicitation_prompt"%'`,
        sql`${sessionEvents.payload} LIKE '%"type":"interaction_resolved"%'`,
        sql`${sessionEvents.payload} LIKE '%"type":"turn_end"%'`
      )
    )
    .orderBy(sessionEvents.sessionId, sessionEvents.seq)
    .all();
  const orphans: UnresolvedInteractionRow[] = [];
  let session: string | undefined;
  let open = new Map<string, UnresolvedInteractionRow>();
  const closeSession = (): void => {
    orphans.push(...open.values());
    open = new Map();
  };
  for (const row of rows) {
    if (row.sessionId !== session) {
      closeSession();
      session = row.sessionId;
    }
    const event = parsePayload(row);
    if (event === null) continue;
    if (event.type === 'turn_end') {
      open.clear();
      continue;
    }
    if (event.type === 'interaction_resolved') {
      open.delete(event.id);
      continue;
    }
    if (!isBlockingInteractionEvent(event)) continue;
    open.set(event.id, {
      sessionId: row.sessionId,
      id: event.id,
      kind: KIND[event.type],
      startedAt: event.startedAt,
    });
  }
  closeSession();
  return orphans;
}

type AskType = keyof typeof KIND;

/** A made-up ask of `type` at `seq`; `startedAt` tracks `seq` so a re-raise is visible. */
function ask(seq: number, id: string, type: AskType = 'approval_required'): SessionEvent {
  return {
    type,
    seq,
    id,
    startedAt: 1_700_000_000_000 + seq,
    remainingMs: 600_000,
    toolName: 'Bash',
    input: '{}',
    hasSuggestions: false,
  } as unknown as SessionEvent;
}

function resolved(seq: number, id: string): SessionEvent {
  return { type: 'interaction_resolved', seq, id, resolution: 'approved' } as SessionEvent;
}

function turnEnd(seq: number): SessionEvent {
  return { type: 'turn_end', seq } as SessionEvent;
}

function other(seq: number): SessionEvent {
  return { type: 'text_delta', seq, text: 'hi' } as unknown as SessionEvent;
}

/** Order-independent key on every field the expiry writes back. */
function keys(rows: UnresolvedInteractionRow[]): string[] {
  return rows.map((r) => `${r.sessionId}|${r.id}|${r.kind}|${r.startedAt}`).sort();
}

/** Run the oracle and the real read over one database; return both key sets. */
function both(db: Db): { oracle: string[]; current: string[] } {
  const current = new SessionEventStore(db).readUnresolvedInteractions();
  return { oracle: keys(oracleUnresolvedInteractions(db)), current: keys(current) };
}

/** Tiny seeded PRNG so the generated fixture is the same on every run. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('readUnresolvedInteractions agrees with the pre-#5535 LIKE scan', () => {
  it('a session with no turn_end: every unanswered ask is open', () => {
    const db = createTestDb();
    new SessionEventStore(db).appendTurn('s', [
      ask(1, 'a'),
      other(2),
      ask(3, 'q', 'question_prompt'),
      ask(4, 'e', 'elicitation_prompt'),
      resolved(5, 'e'),
    ]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toEqual(['s|a|approval|1700000000001', 's|q|question|1700000000003']);
  });

  it('only asks after the last turn_end survive; asks resolved before it are in neither', () => {
    const db = createTestDb();
    new SessionEventStore(db).appendTurn('s', [
      ask(1, 'before-open'),
      ask(2, 'before-resolved'),
      resolved(3, 'before-resolved'),
      turnEnd(4),
      ask(5, 'middle-open'),
      resolved(6, 'late-receipt-of-before-open'),
      turnEnd(7),
      ask(8, 'tail-open'),
      ask(9, 'tail-resolved'),
      resolved(10, 'tail-resolved'),
      other(11),
    ]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toEqual(['s|tail-open|approval|1700000000008']);
  });

  it('an ask answered then raised again is open at its newest start; answered twice is closed', () => {
    const db = createTestDb();
    new SessionEventStore(db).appendTurn('s', [
      turnEnd(1),
      ask(2, 'again'),
      resolved(3, 'again'),
      ask(4, 'again'),
      ask(5, 'twice'),
      resolved(6, 'twice'),
      ask(7, 'twice'),
      resolved(8, 'twice'),
      ask(9, 'repeated'),
      ask(10, 'repeated'),
    ]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toEqual([
      's|again|approval|1700000000004',
      's|repeated|approval|1700000000010',
    ]);
  });

  it('several sessions written interleaved and out of seq order stay apart', () => {
    const db = createTestDb();
    const store = new SessionEventStore(db);
    // Same interaction ids in every session, rows written one at a time,
    // alternating sessions, and each session's later rows written first.
    const plan: [string, SessionEvent][] = [
      ['b', ask(5, 'x')],
      ['a', turnEnd(3)],
      ['c', ask(1, 'x')],
      ['b', turnEnd(4)],
      ['a', ask(4, 'x')],
      ['c', resolved(2, 'x')],
      ['a', ask(1, 'y')],
      ['b', ask(1, 'y')],
      ['c', ask(3, 'y')],
      ['a', resolved(2, 'y')],
      ['b', ask(6, 'z', 'question_prompt')],
    ];
    for (const [session, event] of plan) store.appendTurn(session, [event]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toEqual([
      'a|x|approval|1700000000004',
      'b|x|approval|1700000000005',
      'b|z|question|1700000000006',
      'c|y|approval|1700000000003',
    ]);
  });

  it('a tail longer than one read page is read whole', () => {
    const db = createTestDb();
    const events: SessionEvent[] = [turnEnd(1)];
    for (let i = 0; i < 140; i++) events.push(ask(i + 2, `open-${i}`));
    for (let i = 0; i < 140; i += 3) events.push(resolved(events.length + 1, `open-${i}`));
    new SessionEventStore(db).appendTurn('long', events);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toHaveLength(93);
  });

  it('a nested "turn_end" or an unreadable row is not a turn_end', () => {
    const db = createTestDb();
    const store = new SessionEventStore(db);
    store.appendTurn('s', [
      ask(1, 'before-nested'),
      { type: 'text_delta', seq: 2, meta: { type: 'turn_end' } } as unknown as SessionEvent,
      ask(3, 'before-poison'),
    ]);
    db.$client
      .prepare(
        'INSERT INTO session_events (session_id, seq, payload, created_at) VALUES (?, ?, ?, ?)'
      )
      .run('s', 4, '{"type":"turn_end", not json', new Date().toISOString());
    store.appendTurn('s', [ask(5, 'after-poison')]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current).toEqual([
      's|after-poison|approval|1700000000005',
      's|before-nested|approval|1700000000001',
      's|before-poison|approval|1700000000003',
    ]);
  });

  it('a generated mix of sessions, kinds and turns gives the same set', () => {
    const db = createTestDb();
    const store = new SessionEventStore(db);
    const rand = prng(5535);
    const types: AskType[] = ['approval_required', 'question_prompt', 'elicitation_prompt'];
    const pending: [string, SessionEvent][] = [];
    for (let s = 0; s < 30; s++) {
      const length = Math.floor(rand() * 160);
      for (let seq = 1; seq <= length; seq++) {
        const r = rand();
        const id = `i${Math.floor(rand() * 8)}`;
        const event =
          r < 0.35
            ? ask(seq, id, types[Math.floor(rand() * 3)]!)
            : r < 0.6
              ? resolved(seq, id)
              : r < 0.7
                ? turnEnd(seq)
                : other(seq);
        pending.push([`s${s}`, event]);
      }
    }
    // Write in a shuffled order so insert order says nothing about seq.
    for (let i = pending.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pending[i], pending[j]] = [pending[j]!, pending[i]!];
    }
    for (const [session, event] of pending) store.appendTurn(session, [event]);

    const { oracle, current } = both(db);
    expect(current).toEqual(oracle);
    expect(current.length).toBeGreaterThan(10);
  });
});
