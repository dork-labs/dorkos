// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { isNonFatalErrorCode, UNREADABLE_ENTRY_ERROR_CODE } from '@dorkos/shared/run-outcome';
import type { SessionSnapshot, SessionStatus } from '@dorkos/shared/session-stream';

import {
  UNREADABLE_MESSAGE_TEXT,
  UNREADABLE_PROMPT_TEXT,
  createUnreadablePromptReporter,
  createUnreadableSnapshotReporter,
  parsePendingInteractionsResponse,
  parseRecentSessionsResponse,
  parseSessionEvent,
  parseSessionSnapshot,
} from '../tolerant-session-frames';
import { createSessionMethods } from '../session-methods';
import { createMockSession } from '@dorkos/test-utils/mock-factories';

const STATUS: SessionStatus = {
  contextUsage: null,
  cost: null,
  usage: null,
  cacheStats: null,
  model: null,
  permissionMode: 'default',
  todoCounts: null,
  runningSubagentCount: 0,
  lifecycle: 'idle',
  lastError: null,
  limit: null,
  accountUsage: null,
};

const PLACEHOLDER = {
  type: 'error',
  message: UNREADABLE_MESSAGE_TEXT,
  code: UNREADABLE_ENTRY_ERROR_CODE,
};
const PROMPT_NOTE = {
  type: 'error',
  message: UNREADABLE_PROMPT_TEXT,
  code: UNREADABLE_ENTRY_ERROR_CODE,
};

const GOOD_BEFORE = {
  id: 'm1',
  role: 'user' as const,
  content: 'Hello',
};
const GOOD_AFTER = {
  id: 'm3',
  role: 'assistant' as const,
  content: 'Done',
  parts: [{ type: 'text' as const, text: 'Done' }],
};

function snapshotWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    messages: [],
    inProgressTurn: null,
    status: STATUS,
    pendingInteractions: [],
    queuedMessages: [],
    canvas: [],
    cursor: 5,
    ...overrides,
  };
}

describe('the unreadable-entry code', () => {
  it('is non-fatal, so a stand-in can never count as the turn failing', () => {
    expect(isNonFatalErrorCode(UNREADABLE_ENTRY_ERROR_CODE)).toBe(true);
  });
});

describe('parseSessionSnapshot', () => {
  it('returns a fully valid snapshot unchanged, with nothing unreadable', () => {
    const valid: SessionSnapshot = snapshotWith({
      messages: [GOOD_BEFORE, GOOD_AFTER],
    }) as SessionSnapshot;

    const result = parseSessionSnapshot(valid);

    expect(result).toEqual({ ok: true, snapshot: valid, unreadable: [] });
  });

  it('keeps a message whose one part is unreadable, replacing only that part', () => {
    const result = parseSessionSnapshot(
      snapshotWith({
        messages: [
          GOOD_BEFORE,
          {
            id: 'm2',
            role: 'assistant',
            content: 'Let me ask',
            parts: [
              { type: 'text', text: 'Let me ask' },
              { type: 'tool_call', toolName: 'AskUserQuestion' },
            ],
          },
          GOOD_AFTER,
        ],
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(result.snapshot.messages[1]!.parts).toEqual([
      { type: 'text', text: 'Let me ask' },
      PLACEHOLDER,
    ]);
    expect(result.unreadable).toHaveLength(1);
    expect(result.unreadable[0]!.path).toMatch(/^messages\.1\.parts\.1\./);
  });

  it('replaces a message it cannot salvage with an assistant placeholder in the same position', () => {
    const result = parseSessionSnapshot(
      snapshotWith({
        messages: [GOOD_BEFORE, { id: 'm2', role: 'robot', content: 42 }, GOOD_AFTER],
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.messages[0]).toEqual(GOOD_BEFORE);
    expect(result.snapshot.messages[1]).toEqual({
      id: 'm2',
      role: 'assistant',
      content: '',
      parts: [PLACEHOLDER],
    });
    expect(result.snapshot.messages[2]).toEqual(GOOD_AFTER);
  });

  it('shows a note for an unreadable pending interaction the turn does not show', () => {
    // A session still blocked after turn_end has no in-progress turn: without
    // the note, the person is told the agent waits on them with nothing to answer.
    const result = parseSessionSnapshot(
      snapshotWith({
        messages: [GOOD_BEFORE],
        pendingInteractions: [{ type: 'question', id: 'q9', questions: 'unreadable' }],
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.pendingInteractions).toEqual([]);
    expect(result.snapshot.messages).toEqual([
      GOOD_BEFORE,
      { id: 'unreadable-interaction-q9', role: 'assistant', content: '', parts: [PROMPT_NOTE] },
    ]);
    expect(result.unreadable[0]!.path).toMatch(/^pendingInteractions\.0/);
  });

  it('adds no second note when the in-progress turn already carries that prompt', () => {
    const result = parseSessionSnapshot(
      snapshotWith({
        inProgressTurn: [
          { type: 'turn_start', seq: 4 },
          { type: 'question_prompt', seq: 5, id: 'q1', questions: 'unreadable' },
        ],
        pendingInteractions: [{ type: 'question', id: 'q1', questions: 'unreadable' }],
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.messages).toEqual([]);
    expect(result.snapshot.inProgressTurn).toEqual([
      { type: 'turn_start', seq: 4 },
      { seq: 5, ...PROMPT_NOTE },
    ]);
  });

  it('still rejects a snapshot whose envelope cannot be read', () => {
    expect(parseSessionSnapshot(snapshotWith({ cursor: 'later' })).ok).toBe(false);
    expect(parseSessionSnapshot({ nope: true }).ok).toBe(false);
    expect(parseSessionSnapshot(null).ok).toBe(false);
  });
});

describe('parseSessionEvent', () => {
  it('passes a valid event through', () => {
    expect(parseSessionEvent({ type: 'turn_start', seq: 1 })).toEqual({
      ok: true,
      event: { type: 'turn_start', seq: 1 },
      unreadable: null,
    });
  });

  it('keeps a wait status whose reason a newer server added (DOR-3441)', () => {
    const wait = { type: 'system_status', seq: 2, message: 'Busy.', reason: 'a_newer_reason' };
    expect(parseSessionEvent(wait)).toEqual({ ok: true, event: wait, unreadable: null });
  });

  it.each(['question_prompt', 'approval_required', 'elicitation_prompt'])(
    'shows an unreadable %s as a tagged inline notice at the same seq',
    (type) => {
      const result = parseSessionEvent({ type, seq: 9, id: 'x' });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.event).toEqual({ seq: 9, ...PROMPT_NOTE });
      expect(result.unreadable?.path.startsWith(type)).toBe(true);
    }
  );

  it('still rejects an unreadable non-prompt event', () => {
    expect(parseSessionEvent({ type: 'text_delta', seq: 2 }).ok).toBe(false);
  });

  it('rejects an unreadable prompt with no usable seq', () => {
    expect(parseSessionEvent({ type: 'question_prompt', id: 'q' }).ok).toBe(false);
  });
});

describe('a chat’s runs from a newer server (spec `turns-survive-restarts` §4.6)', () => {
  /** One run as the server sends it. */
  const run = (overrides: Record<string, unknown> = {}) => ({
    id: '01RUNDEMO00000000000000000',
    chatSeq: 1,
    status: 'ended',
    openedBy: 'caller',
    attempt: 1,
    waitReason: null,
    queueMessageId: null,
    queuePosition: null,
    waitingOnPerson: false,
    ending: 'process_died',
    notice: 'restart_stopped',
    runtimeTurnRef: 3,
    warnings: [],
    createdAt: '2026-11-25T09:00:00.000Z',
    startedAt: '2026-11-25T09:00:01.000Z',
    endedAt: '2026-11-25T09:02:00.000Z',
    ...overrides,
  });

  it('reads a line this window does not know as no line, and keeps the frame', () => {
    const result = parseSessionEvent({
      type: 'run_update',
      seq: 4,
      runs: [run({ notice: 'line_from_a_newer_server' })],
    });

    expect(result).toMatchObject({ ok: true, event: { runs: [{ notice: null }] } });
  });

  it('leaves out only a run whose status this window does not know', () => {
    const result = parseSessionEvent({
      type: 'run_update',
      seq: 4,
      runs: [run(), run({ id: '01RUNNEWER0000000000000000', chatSeq: 2, status: 'resuming' })],
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.event.type !== 'run_update') return;
    expect(result.event.runs.map((kept) => kept.id)).toEqual(['01RUNDEMO00000000000000000']);
    expect(result.unreadable?.path).toBe('runs.1.status');
  });

  it('does the same for the runs a snapshot carries', () => {
    const result = parseSessionSnapshot(snapshotWith({ runs: [run({ notice: 'chain_cap' })] }));

    expect(result).toMatchObject({ ok: true, snapshot: { runs: [{ notice: null }] } });
  });
});

describe('parsePendingInteractionsResponse', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps readable entries and drops an unreadable one', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = parsePendingInteractionsResponse({
      interactions: [{ sessionId: 's1', interaction: { type: 'question', id: 'q' } }],
      warnings: ['one runtime is offline'],
    });

    expect(result).toEqual({ interactions: [], warnings: ['one runtime is offline'] });
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('returns a valid response untouched and throws on a body that is not a list', () => {
    expect(parsePendingInteractionsResponse({ interactions: [] })).toEqual({ interactions: [] });
    expect(() => parsePendingInteractionsResponse({ nope: true })).toThrow();
  });
});

describe('unreadable-entry reporters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once per session for snapshots, and never for a clean snapshot', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = createUnreadableSnapshotReporter('Test');
    const entry = { path: 'messages.1', message: 'bad' };

    report('a', []);
    report('a', [entry]);
    report('a', [entry]);
    report('b', [entry]);

    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('warns once per prompt, however often a replay re-delivers it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = createUnreadablePromptReporter('Test');
    const entry = { path: 'question_prompt.questions', message: 'bad' };

    report('a', 3, entry);
    report('a', 3, entry);
    report('a', 4, entry);

    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('parseRecentSessionsResponse (DOR-2233)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const first = createMockSession({ id: '0b8e5a52-3c1d-4e6f-9a7b-2c3d4e5f6a7b' });
  const second = createMockSession({ id: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d' });

  it('drops a session whose id is not a UUID and keeps the rest of the list', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stray = createMockSession({ id: 'notes' });
    const body = { sessions: [first, stray, second], nextCursor: null, agentActivity: {} };
    expect(parseRecentSessionsResponse(body).sessions.map((s) => s.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('drops a malformed row and warns about it once, not on every poll', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const body = {
      sessions: [first, { id: first.id, title: 7 }],
      nextCursor: null,
      agentActivity: {},
    };
    expect(parseRecentSessionsResponse(body).sessions).toEqual([first]);
    parseRecentSessionsResponse(body);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('still rejects a broken envelope', () => {
    expect(() =>
      parseRecentSessionsResponse({ sessions: 'nope', nextCursor: null, agentActivity: {} })
    ).toThrow();
  });

  it('is what the transport uses for the recent-sessions poll', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const body = { sessions: [second, { id: 42 }], nextCursor: null, agentActivity: {} };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }))
    );
    const methods = createSessionMethods('/api', () => 'host', new Map(), new Map());
    const result = await methods.listRecentSessions(5);
    expect(result.sessions.map((s) => s.id)).toEqual([second.id]);
  });
});

describe('listSessions (DOR-4982)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the first page of 200, once, in the order the server sent: what the rail showed', async () => {
    const first = createMockSession({ id: '0b8e5a52-3c1d-4e6f-9a7b-2c3d4e5f6a7b' });
    const second = createMockSession({ id: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d' });
    const body = { sessions: [second, first], nextCursor: 'more' };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetchMock);
    const methods = createSessionMethods('/api', () => 'host', new Map(), new Map());
    const result = await methods.listSessions('/p');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]![0])).toContain('limit=200');
    expect(result.sessions.map((s) => s.id)).toEqual([second.id, first.id]);
  });
});
