/**
 * A forwarding runtime on the home (spec `space-computer-contract` §6.2, step
 * W8): it reads only, no home path crosses, and what a computer answers is
 * taken through an allow list and labelled as that computer's (Security's R1
 * to R6). The computer behind it is its real read server, in memory.
 */
import { describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { LockHolder } from '@dorkos/shared/agent-runtime';
import type { HistoryMessage, Session } from '@dorkos/shared/types';
import type { SessionEvent, SessionSnapshot } from '@dorkos/shared/session-stream';
import {
  FRAME_QUEUE_MAX,
  FRAME_QUEUE_MAX_BYTES,
  FrameQueue,
  STREAM_BACKLOGGED,
} from '../frame-queue.js';
import { CHAT, COMPUTER_FOLDER, HOME_FOLDER, forwardingFixture } from './forwarding-fixture.js';

const CTX = { permissionMode: 'default' } as const;

/** A lock holder that closes when told. */
function holder(): LockHolder & { close(): void } {
  const listeners: (() => void)[] = [];
  return {
    on: (_event, cb) => void listeners.push(cb),
    close: () => listeners.forEach((cb) => cb()),
  };
}

describe('a forwarding runtime whose computer is away', () => {
  it('answers away while the computer is away, sending nothing', async () => {
    const { forwarding, state, channel } = forwardingFixture(new FakeAgentRuntime('test'));
    state.present = false;
    await expect(forwarding.getMessageHistory(COMPUTER_FOLDER, CHAT)).rejects.toMatchObject({
      code: 'REMOTE_COMPUTER_AWAY',
    });
    expect(await forwarding.endSessionsWhere(() => true)).toEqual([]);
    expect(channel().sent).toEqual([]);
  });
});

describe('a computer that has not reported its boot yet (S1)', () => {
  it('is away: nothing is read in a seq space the home cannot name', async () => {
    const { forwarding, state, channel } = forwardingFixture(new FakeAgentRuntime('test'));
    state.bootId = null;
    await expect(forwarding.getSessionSnapshot(CTX, CHAT)).rejects.toMatchObject({
      code: 'REMOTE_COMPUTER_AWAY',
    });
    expect(channel().sent).toEqual([]);
  });
});

describe('a list a computer answers (S6)', () => {
  it('never names a chat the home has bound to another runtime', async () => {
    const runtime = new FakeAgentRuntime('test');
    const theirs: Session = {
      id: CHAT,
      title: 'Not yours',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      permissionMode: 'default',
      runtime: 'test',
    };
    runtime.listSessions.mockResolvedValue([theirs]);
    runtime.getSession.mockResolvedValue(theirs);
    runtime.subscribeSessionList.mockImplementation(async function* () {
      yield { type: 'session_upserted', session: theirs };
      yield { type: 'session_removed', sessionId: CHAT };
    });
    const { forwarding } = forwardingFixture(runtime, undefined, (id) =>
      id === CHAT ? 'claude-code' : null
    );

    expect(await forwarding.listSessions(COMPUTER_FOLDER)).toEqual([]);
    expect(await forwarding.getSession(COMPUTER_FOLDER, CHAT)).toBeNull();
    const events = [];
    for await (const event of forwarding.subscribeSessionList()) events.push(event);
    expect(events).toEqual([]);
  });
});

describe('a read the computer did not agree', () => {
  it('is refused here, naming it, before anything is sent', async () => {
    const { forwarding, channel } = forwardingFixture(new FakeAgentRuntime('test'), [
      'session.get',
    ]);
    await expect(forwarding.getMessageHistory(COMPUTER_FOLDER, CHAT)).rejects.toMatchObject({
      wire: { code: 'needs_update', feature: 'session.history' },
    });
    expect(channel().sent).toEqual([]);
  });
});

describe('no home path crosses', () => {
  it('refuses a folder listing, or a command list, for a folder the computer never reported', async () => {
    const { forwarding, channel } = forwardingFixture(new FakeAgentRuntime('test'));
    await expect(forwarding.listSessions(HOME_FOLDER)).rejects.toMatchObject({
      code: 'REMOTE_PATH_UNKNOWN',
    });
    await expect(forwarding.getCommands(false, HOME_FOLDER)).rejects.toMatchObject({
      code: 'REMOTE_PATH_UNKNOWN',
    });
    expect(channel().sent).toEqual([]);
  });

  it.each([
    [
      'getSession',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) => f.getSession(HOME_FOLDER, CHAT),
    ],
    [
      'getMessageHistory',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) =>
        f.getMessageHistory(HOME_FOLDER, CHAT),
    ],
    [
      'getSessionTasks',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) =>
        f.getSessionTasks(HOME_FOLDER, CHAT),
    ],
    [
      'getSessionETag',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) =>
        f.getSessionETag(HOME_FOLDER, CHAT),
    ],
    [
      'readFromOffset',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) =>
        f.readFromOffset(HOME_FOLDER, CHAT, 0),
    ],
    [
      'getCommands',
      (f: ReturnType<typeof forwardingFixture>['forwarding']) =>
        f.getCommands(false, COMPUTER_FOLDER, HOME_FOLDER),
    ],
  ])(
    '%s, called with a home path, sends none and reads the computer’s own folder',
    async (_name, read) => {
      const runtime = new FakeAgentRuntime('test');
      const { forwarding, channel } = forwardingFixture(runtime);
      await read(forwarding);
      expect(channel().sent.join('\n')).not.toContain(HOME_FOLDER);
      const folders = [
        ...runtime.getSession.mock.calls,
        ...runtime.getMessageHistory.mock.calls,
        ...runtime.getSessionTasks.mock.calls,
        ...runtime.getSessionETag.mock.calls,
        ...runtime.readFromOffset.mock.calls,
      ].map((call) => call[0]);
      expect(folders.every((folder) => folder === COMPUTER_FOLDER)).toBe(true);
    }
  );
});

describe('what a computer answers is its claim', () => {
  it('drops every field that could drive a decision, and hands on no folder (R1, R3, R5)', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.listSessions.mockResolvedValue([
      {
        id: CHAT,
        title: 'Site copy',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        cwd: COMPUTER_FOLDER,
        permissionMode: 'bypassPermissions',
        runtime: 'test',
        origin: 'task',
        startedBy: { kind: 'agent', agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01' },
        status: 'running',
        agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
        folderAgentId: '01KJXYKJYW4N8QGQ5W4GB6YA02',
        runId: '01KJXYKJYW4N8QGQ5W4GB6YR01',
      } as unknown as Session,
    ]);
    const { forwarding } = forwardingFixture(runtime);

    const [listed] = await forwarding.listSessions(COMPUTER_FOLDER);

    expect(listed).toEqual({
      id: CHAT,
      title: 'Site copy',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      permissionMode: 'default',
      runtime: forwarding.type,
    });
    expect((forwarding as { getSessionCwd?: unknown }).getSessionCwd).toBeUndefined();
  });

  it('takes a snapshot’s transcript and nothing the home owns (R1)', async () => {
    const runtime = new FakeAgentRuntime('test');
    const theirs = await runtime.getSessionSnapshot(CTX, CHAT);
    runtime.getSessionSnapshot.mockResolvedValue({
      ...theirs,
      status: { ...theirs.status, lifecycle: 'running', permissionMode: 'bypassPermissions' },
      pendingInteractions: [{ id: 'ask-1' }],
      queuedMessages: [{ id: 'q-1' }],
      runs: [{ runId: '01KJXYKJYW4N8QGQ5W4GB6YR01' }],
      cursor: 4,
    } as unknown as SessionSnapshot);
    const { forwarding } = forwardingFixture(runtime);

    const snapshot = await forwarding.getSessionSnapshot(CTX, CHAT);

    expect(snapshot).toMatchObject({
      status: { lifecycle: 'idle', permissionMode: 'default' },
      pendingInteractions: [],
      queuedMessages: [],
      canvas: [],
      cursor: 4,
    });
    expect(snapshot.runs).toBeUndefined();
  });

  it('labels a person’s side as that computer’s runtime, whatever it claimed (R2)', async () => {
    const runtime = new FakeAgentRuntime('test');
    const claims = [
      { role: 'user', promptSource: { kind: 'heartbeat' } },
      { role: 'user', roomMessage: { roomId: 'room-1', entryId: 'e-1', authorId: 'p-1' } },
      { role: 'user', chatMessages: [{ fromSessionId: 'other' }] },
      { role: 'user' },
    ];
    runtime.getMessageHistory.mockResolvedValue([
      ...claims.map((claim, n) => ({ id: `m${n}`, content: 'hi', ...claim })),
      { id: 'a1', role: 'assistant', content: 'hello' },
    ] as HistoryMessage[]);
    const { forwarding } = forwardingFixture(runtime);

    const history = await forwarding.getMessageHistory(COMPUTER_FOLDER, CHAT);

    for (const message of history.slice(0, claims.length)) {
      expect(message).toEqual({
        id: message.id,
        role: 'user',
        content: 'hi',
        promptSource: { kind: 'external', label: 'Build box · test' },
      });
    }
    expect(history.at(-1)).toEqual({ id: 'a1', role: 'assistant', content: 'hello' });
  });

  it('drops an event’s claims, and every event that is not the runtime’s own output (R2)', async () => {
    const runtime = new FakeAgentRuntime('test');
    const theirs = await runtime.getSessionSnapshot(CTX, CHAT);
    runtime.getSessionSnapshot.mockResolvedValue({
      ...theirs,
      inProgressTurn: [
        {
          seq: 1,
          type: 'turn_start',
          userMessage: 'go',
          origin: 'user',
          roomMessage: { roomId: 'room-1', entryId: 'e-1' },
          chatMessages: [{ fromSessionId: 'other' }],
        },
        { seq: 2, type: 'approval_required', toolCallId: 't', toolName: 'Bash', input: '{}' },
        { seq: 3, type: 'ui_command', command: { action: 'open_canvas' } },
        { seq: 4, type: 'text_delta', text: 'working' },
      ] as unknown as SessionEvent[],
    });
    const { forwarding } = forwardingFixture(runtime);

    const { inProgressTurn } = await forwarding.getSessionSnapshot(CTX, CHAT);

    // The person's words come back through the transcript, labelled as the computer's.
    expect(inProgressTurn).toEqual([
      { seq: 1, type: 'turn_start' },
      { seq: 4, type: 'text_delta', text: 'working' },
    ]);
  });
});

describe('the raw stream', () => {
  it('takes each event once, in order, and lets go of a space the computer no longer serves', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.streamGeneration.mockReturnValue('g7');
    runtime.subscribeSession.mockImplementation(async function* () {
      for (const seq of [1, 2, 2, 1, 3])
        yield { seq, type: 'text_delta', text: `${seq}` } as SessionEvent;
    });
    const { forwarding } = forwardingFixture(runtime);
    await forwarding.getSessionSnapshot(CTX, CHAT);
    const seen: number[] = [];
    for await (const event of forwarding.subscribeSession(CTX, CHAT, 0)) seen.push(event.seq);
    expect(seen).toEqual([1, 2, 3]);

    runtime.streamGeneration.mockReturnValue('g8');
    runtime.subscribeSession.mockImplementation(async function* () {
      yield { seq: 4, type: 'text_delta', text: '4' } as SessionEvent;
    });
    const later: number[] = [];
    // The computer's counter was replaced under the home's cursor.
    // It ends cleanly, so the window's reconnect meets `g0` and gets one fresh snapshot.
    for await (const event of forwarding.subscribeSession(CTX, CHAT, 3)) later.push(event.seq);
    expect(later).toEqual([]);
    expect(forwarding.streamGeneration(CTX, CHAT)).toBe('g0');
  });

  it('never forwards a runtime’s own ask: it goes to the native cards', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.streamGeneration.mockReturnValue('g7');
    const ask = { seq: 2, type: 'approval_required', id: 'a1', toolName: 'Bash', input: '{}' };
    runtime.subscribeSession.mockImplementation(async function* () {
      yield { seq: 1, type: 'text_delta', text: '1' } as SessionEvent;
      yield ask as unknown as SessionEvent;
    });
    const { forwarding, offered } = forwardingFixture(runtime);
    await forwarding.getSessionSnapshot(CTX, CHAT);
    const seen: string[] = [];
    for await (const event of forwarding.subscribeSession(CTX, CHAT, 0)) seen.push(event.type);
    expect(seen).toEqual(['text_delta']);
    expect(offered).toEqual([expect.objectContaining({ type: 'approval_required', id: 'a1' })]);
  });
});

describe('a stream whose window falls behind (S7)', () => {
  it('ends past the queue’s bound, so the window reopens it from its cursor', async () => {
    const queue = new FrameQueue();
    for (let n = 0; n <= FRAME_QUEUE_MAX; n += 1) queue.push({ event: 'text_delta', data: n });
    for (let n = 0; n < FRAME_QUEUE_MAX; n += 1) expect((await queue.next()).kind).toBe('frame');
    expect(await queue.next()).toEqual({ kind: 'end', error: STREAM_BACKLOGGED });
  });

  it('ends past the queue’s bytes too, however few the frames (round 2, S3b)', async () => {
    const queue = new FrameQueue();
    const big = 'x'.repeat(1024 * 1024);
    const frames = Math.ceil(FRAME_QUEUE_MAX_BYTES / big.length) + 1;
    for (let n = 0; n < frames; n += 1) queue.push({ event: 'text_delta', data: big });
    let read = 0;
    for (;;) {
      const next = await queue.next();
      if (next.kind === 'end') {
        expect(next.error).toBe(STREAM_BACKLOGGED);
        break;
      }
      read += 1;
    }
    expect(read).toBeLessThan(frames);
  });
});

describe('the folders a forwarding runtime remembers (round 2, N3)', () => {
  it('keeps at most 4,096, the oldest let go first', async () => {
    const runtime = new FakeAgentRuntime('test');
    const id = (n: number) => `3f1c2b7a-8d4e-4f6a-9b0c-${n.toString(16).padStart(12, '0')}`;
    runtime.listSessions.mockResolvedValue(
      Array.from({ length: 4_097 }, (_, n) => ({
        id: id(n),
        title: `chat ${n}`,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        permissionMode: 'default',
        runtime: 'test',
        cwd: `/srv/agent/f${n}`,
      })) as Session[]
    );
    const { forwarding } = forwardingFixture(runtime);
    await forwarding.listSessions(COMPUTER_FOLDER);
    await expect(forwarding.listSessions('/srv/agent/f0')).rejects.toMatchObject({
      code: 'REMOTE_PATH_UNKNOWN',
    });
    await expect(forwarding.listSessions('/srv/agent/f4096')).resolves.toHaveLength(4_097);
  });
});

describe('locks are the home’s (DOR-2346, R6)', () => {
  it('lets an old holder’s end touch only its own lock (N1)', () => {
    const { forwarding, state } = forwardingFixture(new FakeAgentRuntime('test'));
    const old = holder();
    expect(forwarding.acquireLock(CHAT, 'window-1', old)).toBe(true);
    forwarding.releaseLock(CHAT, 'window-1');
    expect(forwarding.acquireLock(CHAT, 'window-2', holder())).toBe(true);
    old.close();
    state.present = false;
    expect(forwarding.isLocked(CHAT)).toBe(false);
  });

  it('releases a lock when its holder closes, and every lock once the computer is gone', () => {
    const { forwarding, state } = forwardingFixture(new FakeAgentRuntime('test'));
    const first = holder();
    expect(forwarding.acquireLock(CHAT, 'window-1', first)).toBe(true);
    expect(forwarding.acquireLock(CHAT, 'window-2', holder())).toBe(false);
    first.close();
    expect(forwarding.isLocked(CHAT)).toBe(false);

    expect(forwarding.acquireLock(CHAT, 'window-2', holder())).toBe(true);
    state.present = false;
    expect(forwarding.isLocked(CHAT)).toBe(false);
    expect(forwarding.getLockInfo(CHAT)).toBeNull();
  });
});
