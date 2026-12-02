/**
 * The reads' cases (spec `space-computer-contract` §6.2 and §15.2, step W8):
 * a read crosses in parts and comes back through the home's allow list (R1,
 * R3), an older computer's read is refused before anything is sent, every
 * member that would start, steer or stop a turn refuses before any frame (O14),
 * a raw stream dropped mid-way resumes with nothing lost or shown twice (D9),
 * and a cursor from before a computer restart is never resumed (O17).
 *
 * The computer reads from a scripted runtime: a chat's events in a log, each
 * with its seq, served from a resume point and then live as they are added.
 *
 * @module test-utils/wire-cases/reads
 */
import { expect } from 'vitest';
import type { AgentRuntime, SessionOpts } from '@dorkos/shared/agent-runtime';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { SessionEvent, SessionSnapshot } from '@dorkos/shared/session-stream';
import type { Session } from '@dorkos/shared/types';
import { SERVED_READ_FEATURES } from '@dorkos/shared/wire/reads';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { FakeAgentRuntime } from '../fake-agent-runtime.js';
import type { WireCase, WireEnds, WireReadBacking, WireStart } from '../wire-conformance.js';

const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const FOLDER = '/home/agent/projects/site';
const CTX: SessionOpts = { permissionMode: 'default' };

/** A chat at rest, as a snapshot's status says it. */
const IDLE: SessionSnapshot['status'] = {
  contextUsage: null,
  cost: null,
  usage: null,
  accountUsage: null,
  cacheStats: null,
  model: null,
  permissionMode: 'default',
  todoCounts: null,
  runningSubagentCount: 0,
  lifecycle: 'idle',
  lastError: null,
  limit: null,
};

/** What a call threw, or `null` when it did not. */
function thrown(call: () => unknown): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

/** The home names the status and every read. */
const HOME: readonly AgentComputerFeature[] = [
  'computer.status',
  'computer.status.runs',
  'call.cancel',
  ...SERVED_READ_FEATURES,
];

/** One chat's events on the computer, served from a resume point and then live. */
class ScriptedChat {
  readonly events: SessionEvent[] = [];
  private wake: (() => void) | null = null;

  /** Add `n` events. */
  add(n: number): void {
    for (let i = 0; i < n; i += 1) {
      const seq = this.events.length + 1;
      this.events.push({ seq, type: 'text_delta', text: `word ${seq}` } as SessionEvent);
    }
    this.wake?.();
  }

  /** The runtime that serves it. */
  runtime(): AgentRuntime {
    const runtime = new FakeAgentRuntime('test');
    const events = this.events;
    const park = (resolve: () => void) => (this.wake = resolve);
    runtime.streamGeneration.mockImplementation(() => 'g7');
    runtime.getSessionSnapshot.mockImplementation(
      async () =>
        ({
          messages: [],
          inProgressTurn: null,
          status: IDLE,
          pendingInteractions: [],
          queuedMessages: [],
          canvas: [],
          cursor: events.length,
        }) satisfies SessionSnapshot
    );
    runtime.subscribeSession.mockImplementation(async function* (_ctx, _id, since = 0, signal) {
      let next = since;
      while (!signal?.aborted) {
        while (next < events.length) yield events[next++]!;
        await new Promise<void>((resolve) => {
          park(resolve);
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
    });
    return runtime;
  }
}

/** What a computer with one runtime, `test`, reads from. */
function backing(runtime: AgentRuntime): WireReadBacking {
  return { runtimes: { test: runtime }, chats: { [CHAT]: { runtime: 'test', cwd: FOLDER } } };
}

/** An agent computer that serves the reads, and a home that names them. */
const reading = (runtime: AgentRuntime): WireStart => ({
  computer: SESSION_RELAY_FEATURES,
  home: HOME,
  reads: backing(runtime),
});

/** Run a home-side read to its end, delivering every frame it needs. */
async function across<T>(ends: WireEnds, read: () => Promise<T>): Promise<T> {
  const pending = read();
  pending.catch(() => undefined);
  await ends.settle();
  return pending;
}

/** Take events from an iterator until `count` came, delivering frames as they go. */
async function take(
  ends: WireEnds,
  events: AsyncIterator<SessionEvent>,
  count: number
): Promise<number[]> {
  const seqs: number[] = [];
  while (seqs.length < count) {
    const next = events.next();
    await ends.settle();
    const { value, done } = await next;
    if (done) break;
    seqs.push(value.seq);
  }
  return seqs;
}

export const READ_CASES: readonly WireCase[] = [
  {
    name: 'a read crosses in parts and comes back through the home’s allow list (R1, R3)',
    async run(runner) {
      const runtime = new FakeAgentRuntime('test');
      runtime.listSessions.mockResolvedValue([
        {
          id: CHAT,
          title: 'Site copy',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          cwd: FOLDER,
          permissionMode: 'bypassPermissions',
          runtime: 'test',
          origin: 'room',
          originRoomId: 'room-1',
          account: '/home/agent/.claude',
        } as Session,
      ]);
      const ends = await runner.start(reading(runtime));
      await ends.settle();
      const forwarding = ends.forwarding('test', [FOLDER]);

      const [listed] = await across(ends, () => forwarding.listSessions(FOLDER));

      expect(listed).toEqual({
        id: CHAT,
        title: 'Site copy',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        permissionMode: 'default',
        runtime: forwarding.type,
      });
    },
  },
  {
    name: 'a read the computer does not name is refused before anything is sent',
    async run(runner) {
      const ends = await runner.start({ computer: SESSION_RELAY_FEATURES, home: HOME });
      await ends.settle();
      const forwarding = ends.forwarding('test', [FOLDER]);

      await expect(
        across(ends, () => forwarding.getMessageHistory(FOLDER, CHAT))
      ).rejects.toMatchObject({
        code: 'REMOTE_READ_FAILED',
        wire: { code: 'needs_update', feature: 'session.history' },
      });
      expect(ends.readsHandled()).toEqual([]);
    },
  },
  {
    name: 'every member that would start, steer or stop a turn refuses before any frame (O14)',
    async run(runner) {
      const ends = await runner.start(reading(new FakeAgentRuntime('test')));
      await ends.settle();
      const forwarding = ends.forwarding('test', [FOLDER]);
      const refused = [
        () => forwarding.sendMessage(CHAT, 'hello'),
        () => forwarding.executeCommandIntent(CHAT, 'compact'),
        () => forwarding.approveTool(CHAT, 'tool-1', true),
        () => forwarding.submitAnswers(CHAT, 'tool-1', {}),
        () => forwarding.submitElicitation(CHAT, 'ask-1', 'accept'),
        () => forwarding.stopTask(CHAT, 'task-1'),
        () => forwarding.interruptQuery(CHAT),
      ];
      for (const member of refused) {
        expect(thrown(member)).toMatchObject({ code: 'REMOTE_TURNS_USE_TURN_PORT' });
      }
      await ends.settle();
      expect(ends.readsHandled()).toEqual([]);
    },
  },
  {
    name: 'a raw stream dropped mid-way resumes from its last cursor, nothing lost or shown twice (D9)',
    async run(runner) {
      const chat = new ScriptedChat();
      const ends = await runner.start(reading(chat.runtime()));
      await ends.settle();
      const forwarding = ends.forwarding('test', [FOLDER]);
      await across(ends, () => forwarding.getSessionSnapshot(CTX, CHAT));
      const generation = forwarding.streamGeneration(CTX, CHAT);

      const first = forwarding.subscribeSession(CTX, CHAT, 0)[Symbol.asyncIterator]();
      chat.add(2);
      const before = await take(ends, first, 2);
      ends.drop();
      chat.add(2);
      await ends.redial();
      await ends.settle();

      expect(forwarding.streamGeneration(CTX, CHAT)).toBe(generation);
      const second = forwarding.subscribeSession(CTX, CHAT, before.at(-1))[Symbol.asyncIterator]();
      const after = take(ends, second, 3);
      chat.add(1);
      expect([...before, ...(await after)]).toEqual([1, 2, 3, 4, 5]);
      void second.return?.();
    },
  },
  {
    name: 'a cursor from before a computer restart is never resumed, and a first one gets a snapshot (O17)',
    async run(runner) {
      const chat = new ScriptedChat();
      const start = reading(chat.runtime());
      const ends = await runner.start(start);
      await ends.settle();
      const forwarding = ends.forwarding('test', [FOLDER]);
      expect(forwarding.streamGeneration(CTX, CHAT)).toBe('g0');
      chat.add(1);
      await across(ends, () => forwarding.getSessionSnapshot(CTX, CHAT));
      const before = forwarding.streamGeneration(CTX, CHAT);
      expect(before).not.toBe('g0');
      const live = forwarding.subscribeSession(CTX, CHAT, 1)[Symbol.asyncIterator]();
      const next = live.next();
      await ends.settle();
      const resume = ends
        .readsHandled()
        .map((frame) => (frame as { request?: { resume?: string } }).request?.resume)
        .find((cursor) => cursor !== undefined);
      expect(resume).toMatch(/^[0-9a-f-]+-\d+-g\d+-\d+$/);

      await ends.restart('computer', start.computer);
      await ends.settle();
      void next;

      expect(forwarding.streamGeneration(CTX, CHAT)).not.toBe(before);
      expect(thrown(() => forwarding.subscribeSession(CTX, CHAT, 1))).toMatchObject({
        name: 'StaleResumeCursorError',
      });
    },
  },
];
