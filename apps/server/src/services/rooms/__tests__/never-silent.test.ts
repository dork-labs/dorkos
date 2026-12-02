/**
 * A person is never left in silence (DOR-2823).
 *
 * Four promises, driven through the real {@link RoomService} and dispatcher
 * with only the turn runner scripted:
 *
 * - **The receipt.** An agent picked to answer a person's message gets 👀 on
 *   it at once, and it comes off when that agent's turn ends.
 * - **Busy is a wait, not a drop.** A launch the runtime refuses as busy waits
 *   its turn as a saved run (T10b), and the room says nothing unless the wait
 *   runs out.
 * - **The reason, when nobody can answer.** A message that reached no agent
 *   because there was nobody to reach writes no entry (the app shows the hint
 *   above the composer), but the server logs why.
 * - **Out of usage says when.** A turn that failed on a usage limit names the
 *   time it resets instead of "ran into a problem".
 *
 * @module server/services/rooms/tests/never-silent
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  ROOM_RECEIPT_EMOJI,
  type RoomEntry,
  type RoomWithRoster,
} from '@dorkos/shared/room-schemas';
import { logger } from '../../../lib/logger.js';
import type { RoomService } from '../room-service.js';
import { EFFECT_RETRY_BACKOFF_MS } from '../../runs/effects/worker.js';
import {
  agentLookupFor,
  createRoomHarness,
  gatedRunner,
  outcomeRunner,
  scriptedRunner,
  settleUntil,
  type ScriptedTurnRunner,
  viewerOf,
} from './room-test-harness.js';
import type { HarnessComputer } from './room-test-record.js';
import type { TurnRun } from '../../runs/index.js';

const AGENTS = agentLookupFor({
  '/agents/ana': { name: 'ana' },
  '/agents/bo': { name: 'bo' },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Wired {
  /** The harness's computer face, which can refuse a hand-over as busy. */
  computer: HarnessComputer;
  /** Ana's newest run in the room. */
  run(): TurnRun | undefined;
  setHandle(authorId: string, handle: string): void;
  service: RoomService;
  human: string;
  room: RoomWithRoster;
  ana: string;
  bo: string;
}

function open(
  runner: ScriptedTurnRunner,
  opts: {
    agentPaths?: string[];
    usageLimitFor?: (sessionId: string) => { resetsAt: string | null } | null;
  } = {}
): Wired {
  const harness = createRoomHarness({
    agents: AGENTS,
    runner,
    ...(opts.usageLimitFor ? { usageLimitFor: opts.usageLimitFor } : {}),
  });
  const room = harness.service.createRoom(
    {
      kind: 'channel',
      title: 'Poster',
      members: [],
      agentPaths: opts.agentPaths ?? ['/agents/ana', '/agents/bo'],
    },
    harness.viewer
  );
  const ana = harness.authors.resolveAgent('/agents/ana', 'ana').id;
  return {
    computer: harness.computer!,
    run: () => harness.record.line.latestFor(room.id, ana),
    setHandle: (authorId, handle) => harness.authors.setHandle(authorId, handle),
    service: harness.service,
    human: harness.human,
    room,
    ana,
    bo: harness.authors.resolveAgent('/agents/bo', 'bo').id,
  };
}

function receiptsOn(w: Wired, entry: RoomEntry): string[] {
  return w.service
    .reactionsFor(w.room.id, entry.id)
    .filter((r) => r.emoji === ROOM_RECEIPT_EMOJI)
    .flatMap((r) => r.authorIds ?? []);
}

function notices(w: Wired): string[] {
  return w.service
    .listEntries(w.room.id, viewerOf(w.service, w.human), { limit: 200 })
    .filter((e) => e.kind === 'notice')
    .map((e) => e.body.text);
}

describe('the 👀 receipt', () => {
  it('goes on the moment an agent is picked, and comes off when its turn ends', async () => {
    const runner = gatedRunner();
    const w = open(runner);
    const asked = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    expect(receiptsOn(w, asked)).toEqual([w.ana]);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runner.holdsFor(w.ana)).toBe(1);
    expect(receiptsOn(w, asked)).toEqual([w.ana]);

    runner.releaseAll();
    await w.service.triggersIdle();
    expect(receiptsOn(w, asked)).toEqual([]);
  });

  it('is the room’s alone: an agent cannot put 👀 on a message itself', () => {
    const w = open(scriptedRunner(() => null));
    const asked = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: 'hello',
    });
    let code: string | undefined;
    try {
      w.service.toggleReaction(
        w.room.id,
        asked.id,
        viewerOf(w.service, w.ana),
        ROOM_RECEIPT_EMOJI,
        true
      );
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    expect(code).toBe('RECEIPT_EMOJI_RESERVED');
  });

  it('is never put on an agent’s message', async () => {
    const w = open(scriptedRunner(() => null));
    const said = w.service.post(w.room.id, viewerOf(w.service, w.bo), {
      authorId: w.bo,
      text: '@ana deploy is out',
    });
    await w.service.triggersIdle();
    expect(receiptsOn(w, said)).toEqual([]);
  });
});

describe('a busy chat is a wait, not a retry (T10b)', () => {
  it('answers once its chat is free, and says nothing while it waits', async () => {
    const runner = scriptedRunner(() => 'done');
    const w = open(runner, { agentPaths: ['/agents/ana'] });
    w.computer.refuseAsBusy(1);
    w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await settleUntil(() => waiting(w), 'the run waiting');
    expect(runner.turns).toHaveLength(0);
    // Its next try is the worker's backoff away; nothing is said meanwhile.
    await new Promise((resolve) => setTimeout(resolve, EFFECT_RETRY_BACKOFF_MS[0] + 300));
    await w.service.triggersIdle();
    expect(runner.turns).toHaveLength(1);
    expect(notices(w)).toEqual([]);
  });

  it('keeps the receipt on while it waits for the agent', async () => {
    const runner = scriptedRunner(() => 'done');
    const w = open(runner, { agentPaths: ['/agents/ana'] });
    w.computer.refuseAsBusy(Number.POSITIVE_INFINITY);
    const asked = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await settleUntil(() => waiting(w), 'the run waiting');
    expect(receiptsOn(w, asked)).toEqual([w.ana]);
  });

  it('is taken back by Stop, receipt and all', async () => {
    const runner = scriptedRunner(() => 'done');
    const w = open(runner, { agentPaths: ['/agents/ana'] });
    w.computer.refuseAsBusy(Number.POSITIVE_INFINITY);
    const asked = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await settleUntil(() => waiting(w), 'the run waiting');
    await w.service.haltRoom(w.room.id, viewerOf(w.service, w.human));
    await w.service.triggersIdle();
    expect(receiptsOn(w, asked)).toEqual([]);
    expect(w.run()).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'halted' },
    });
    expect(runner.turns).toHaveLength(0);
  });
});

/** Whether Ana's run in the room waits on its busy chat. */
function waiting(w: Wired): boolean {
  return w.run()?.waitReason === 'chat_busy';
}

describe('when nobody can answer', () => {
  it('stays quiet in a channel whose person chose no lead', async () => {
    const w = open(scriptedRunner(() => null));
    w.service.updateRoom(w.room.id, viewerOf(w.service, w.human), { leadAuthorId: null });
    w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: 'what is next?',
    });
    await w.service.triggersIdle();
    expect(notices(w)).toEqual([]);
  });

  it('stays quiet (writes no entry) in a channel with no agents, and logs why', async () => {
    const reported = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const w = open(
      scriptedRunner(() => null),
      { agentPaths: [] }
    );
    const first = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: 'hello?',
    });
    await w.service.triggersIdle();
    w.service.post(w.room.id, viewerOf(w.service, w.human), { authorId: w.human, text: 'anyone?' });
    await w.service.triggersIdle();

    // A stored line would bump unread counts in people-only channels, so the
    // app shows the hint instead and the log carries the reason.
    expect(
      w.service
        .listEntries(w.room.id, viewerOf(w.service, w.human), { limit: 50 })
        .map((e) => e.kind)
    ).toEqual(['post', 'post']);
    expect(reported).toHaveBeenCalledWith('[rooms] nobody was picked to answer a person', {
      roomId: w.room.id,
      entryId: first.id,
      reason: 'no_agents',
    });
  });

  it('says nothing about a message that named only a person', async () => {
    const w = open(scriptedRunner(() => null));
    w.service.updateRoom(w.room.id, viewerOf(w.service, w.human), { leadAuthorId: null });
    w.setHandle(w.human, 'dorian');
    const posted = w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@dorian note to self',
    });
    expect(posted.mentions).toEqual([w.human]);
    await w.service.triggersIdle();
    expect(notices(w)).toEqual([]);
  });

  it('says nothing when the message was for somebody', async () => {
    const w = open(scriptedRunner(() => 'on it'));
    w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await w.service.triggersIdle();
    expect(notices(w)).toEqual([]);
  });
});

describe('out of usage', () => {
  it('says when the agent can answer again, read from the chat the turn ran on', async () => {
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const runner = outcomeRunner(() => ({ text: null, unanswered: 'failed' }));
    const asked: string[] = [];
    const w = open(runner, {
      agentPaths: ['/agents/ana'],
      usageLimitFor: (sessionId) => {
        asked.push(sessionId);
        return sessionId === runner.turns[0]?.sessionId ? { resetsAt } : null;
      },
    });
    w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await w.service.triggersIdle();
    expect(asked).toHaveLength(1);
    const line = notices(w).at(-1) ?? '';
    expect(line).toContain('is out of usage until ');
    expect(line).not.toContain('ran into a problem');
  });

  it('treats a reset already past as an ordinary failure', async () => {
    const resetsAt = new Date(Date.now() - 60_000).toISOString();
    const runner = outcomeRunner(() => ({ text: null, unanswered: 'failed' }));
    const w = open(runner, { agentPaths: ['/agents/ana'], usageLimitFor: () => ({ resetsAt }) });
    w.service.post(w.room.id, viewerOf(w.service, w.human), {
      authorId: w.human,
      text: '@ana what is next?',
    });
    await w.service.triggersIdle();
    expect(notices(w).at(-1)).toContain('ran into a problem');
  });
});
