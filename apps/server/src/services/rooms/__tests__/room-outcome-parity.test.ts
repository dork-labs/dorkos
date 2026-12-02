/**
 * The parity table for room turns through the turn port (spec
 * `turns-survive-restarts` §3.10 T10a, DOR-5221): every line a room writes
 * after an agent's turn, or in place of one, case by case. It landed green
 * before rooms moved onto the port, and stays green after.
 *
 * **What these rows cover.** Each drives the real room service and dispatcher
 * with the turn RUNNER scripted, so they hold the room's half: which line each
 * runner answer becomes. They cannot see the port. The rows the move could
 * change (posted, declined, failed, busy then answered, the runtime gone,
 * paused) are driven again through the production runner over the real turn
 * port in `room-outcome-parity-port.test.ts`, with the same lines. Four cases
 * are held by their own suites, which run beside this one: a pause mid-turn
 * (`room-paused-mid-turn.test.ts`), the re-seat path and a continuation that
 * counts as answered (`reseat/__tests__/reseat-in-room.test.ts`), and an
 * accepted private `chat_send` (`room-private-answers.test.ts`).
 *
 * @module server/services/rooms/tests/room-outcome-parity
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { RoomTurnRuntimeGoneError } from '../room-turn-port.js';
import type { RoomService } from '../room-service.js';
import {
  agentLookupFor,
  createRoomHarness,
  gatedRunner,
  outcomeRunner,
  scriptedRunner,
  type ScriptedTurnRunner,
  viewerOf,
} from './room-test-harness.js';

const AGENTS = agentLookupFor({
  '/agents/ana': { name: 'ana', displayName: 'Ana' },
  '/agents/bo': { name: 'bo', displayName: 'Bo' },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Wired {
  service: RoomService;
  human: string;
  room: RoomWithRoster;
  ana: string;
  bo: string;
}

function open(
  runner: ScriptedTurnRunner,
  opts: {
    usageLimitFor?: (sessionId: string) => { resetsAt: string | null } | null;
    maxAutomaticTurnsPerRoomPerHour?: number;
    holdCeilingMs?: number;
  } = {}
): Wired & { harness: ReturnType<typeof createRoomHarness> } {
  const harness = createRoomHarness({
    agents: AGENTS,
    runner,
    ...(opts.usageLimitFor ? { usageLimitFor: opts.usageLimitFor } : {}),
    ...(opts.holdCeilingMs !== undefined ? { holdCeilingMs: opts.holdCeilingMs } : {}),
    ...(opts.maxAutomaticTurnsPerRoomPerHour !== undefined
      ? { maxAutomaticTurnsPerRoomPerHour: opts.maxAutomaticTurnsPerRoomPerHour }
      : {}),
  });
  const room = harness.service.createRoom(
    { kind: 'channel', title: 'Backend', members: [], agentPaths: ['/agents/ana', '/agents/bo'] },
    harness.viewer
  );
  return {
    harness,
    service: harness.service,
    human: harness.human,
    room,
    ana: harness.authors.resolveAgent('/agents/ana', 'ana').id,
    bo: harness.authors.resolveAgent('/agents/bo', 'bo').id,
  };
}

/** The lines the room wrote about Ana, as notice kinds; a busy line names its variant. */
function linesAboutAna(w: Wired): string[] {
  return w.service
    .listEntries(w.room.id, viewerOf(w.service, w.human), { limit: 200 })
    .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === w.ana)
    .map((entry) => {
      const kind = entry.body.notice ?? 'unknown';
      if (kind !== 'agent_busy') return kind;
      if (entry.body.text.includes('for a long time')) return 'agent_busy:waited-too-long';
      return entry.body.text.includes('busy in its own chat') ? 'agent_busy:own-chat' : kind;
    });
}

/** Every notice the room wrote, about anyone, as notice kinds. */
function allLines(w: Wired): string[] {
  return w.service
    .listEntries(w.room.id, viewerOf(w.service, w.human), { limit: 200 })
    .filter((entry) => entry.kind === 'notice')
    .map((entry) => entry.body.notice ?? 'unknown');
}

/** Wait until the scripted runner holds a turn for Ana. */
async function untilHeld(
  runner: { holdsFor(authorId: string): number },
  ana: string
): Promise<void> {
  for (let hop = 0; hop < 500 && runner.holdsFor(ana) === 0; hop += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** A person asks Ana directly. */
function personAsksAna(w: Wired): void {
  w.service.post(w.room.id, viewerOf(w.service, w.human), {
    authorId: w.human,
    text: '@ana is the build green?',
  });
}

/** One row: a case, and the lines the room writes for it. */
interface Row {
  /** What happened. */
  case: string;
  /** Drive the case and answer the lines the room wrote. */
  drive: () => Promise<string[]>;
  /** The lines, as they were before the move and must stay. */
  lines: string[];
}

const ROWS: Row[] = [
  {
    case: 'the agent posted through the tool',
    drive: async () => {
      const w = open(scriptedRunner(() => 'green'));
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'the agent reacted and said nothing',
    drive: async () => {
      const runner = outcomeRunner((request) => {
        w.service.toggleReaction(
          w.room.id,
          request.entry.id,
          viewerOf(w.service, w.ana),
          '👍',
          true
        );
        return { text: null };
      });
      const w: Wired = open(runner);
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'a person asked and the agent said nothing',
    drive: async () => {
      const w = open(scriptedRunner(() => null));
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['agent_declined'],
  },
  {
    case: 'another agent asked and the agent said nothing',
    drive: async () => {
      const w = open(scriptedRunner(() => null));
      w.service.post(w.room.id, viewerOf(w.service, w.bo), {
        authorId: w.bo,
        text: '@ana is the build green?',
      });
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'nobody asked (the agent was engaged) and it said nothing',
    drive: async () => {
      const w = open(scriptedRunner(() => null));
      w.service.updateMembership(w.room.id, viewerOf(w.service, w.human), w.ana, 'always');
      w.service.post(w.room.id, viewerOf(w.service, w.human), {
        authorId: w.human,
        text: 'the build is green',
      });
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'the turn failed',
    drive: async () => {
      const w = open(outcomeRunner(() => ({ text: null, unanswered: 'failed' })));
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['turn_failed'],
  },
  {
    case: 'the turn failed on a usage limit (the line names when it resets)',
    drive: async () => {
      const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
      const w = open(
        outcomeRunner(() => ({ text: null, unanswered: 'failed' })),
        {
          usageLimitFor: () => ({ resetsAt }),
        }
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['turn_failed'],
  },
  {
    case: 'the runtime refused the turn (the line names the refusal)',
    drive: async () => {
      const w = open(
        outcomeRunner(() => ({
          text: null,
          unanswered: 'failed',
          failure: { detail: 'refused', refusal: 'The account is signed out.' },
        }))
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['turn_failed'],
  },
  {
    case: 'the turn never started (the runner threw)',
    drive: async () => {
      const w = open(outcomeRunner(() => ({ throws: new Error('the session would not open') })));
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['turn_failed'],
  },
  {
    case: "the chat's runtime is not running on this server",
    drive: async () => {
      const w = open(
        outcomeRunner(() => ({ throws: new RoomTurnRuntimeGoneError('codex', 'session-1') }))
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['runtime_gone'],
  },
  {
    case: 'the agent was paused before its turn',
    drive: async () => {
      const paused = Object.assign(new Error('Ana is paused.'), { code: 'AGENT_PAUSED' });
      const w = open(outcomeRunner(() => ({ throws: paused })));
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['agent_paused'],
  },
  {
    case: 'a person stopped the turn while it ran',
    drive: async () => {
      const runner = gatedRunner();
      const w = open(runner);
      personAsksAna(w);
      for (let hop = 0; hop < 200 && runner.holdsFor(w.ana) === 0; hop += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await w.service.haltRoom(w.room.id, viewerOf(w.service, w.human));
      await w.service.triggersIdle();
      // The halt's own line is the room's, not about Ana; nothing else is written.
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'the answer came late, and was posted through the tool',
    drive: async () => {
      const runner: ScriptedTurnRunner = outcomeRunner((request) => ({
        text: null,
        late: Promise.resolve().then(() => {
          runner.sayInRoom(request, 'green, late');
          return { text: 'green, late', waitedMs: 1 };
        }),
      }));
      const w: Wired = open(runner);
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    case: 'the answer came late and said nothing',
    drive: async () => {
      const w = open(
        outcomeRunner(() => ({ text: null, late: Promise.resolve({ text: null, waitedMs: 1 }) }))
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['agent_declined'],
  },
  {
    case: 'a late answer never landed',
    drive: async () => {
      const w = open(
        outcomeRunner(() => ({ text: null, late: Promise.reject(new Error('stream lost')) }))
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['turn_failed'],
  },
  {
    // T10b: a busy chat is a wait, not a retry. The run waits its turn, with no
    // line, and is answered once the chat is free.
    case: 'the chat was busy, then the agent answered',
    drive: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const w = open(scriptedRunner(() => 'green'));
      w.harness.computer!.refuseAsBusy(1);
      personAsksAna(w);
      await vi.advanceTimersByTimeAsync(2_000);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: [],
  },
  {
    // T10b: the `busy` line is written only for a wait that ran out. Its chat
    // here was busy with something that is not a room's turn, so the line says
    // it was busy in its own chat, not working in another one.
    case: 'the chat stayed busy until its wait ran out',
    drive: async () => {
      const w = open(
        scriptedRunner(() => 'green'),
        { holdCeilingMs: 50 }
      );
      w.harness.computer!.refuseAsBusy(Number.POSITIVE_INFINITY);
      personAsksAna(w);
      await new Promise((resolve) => setTimeout(resolve, 60));
      await w.harness.record.worker.runOnce();
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['agent_busy:own-chat'],
  },
  {
    case: 'a re-mention while its own turn runs: held, then answered next, no busy line (DOR-1230)',
    drive: async () => {
      const runner = gatedRunner();
      const w = open(runner);
      personAsksAna(w);
      await untilHeld(runner, w.ana);
      w.service.post(w.room.id, viewerOf(w.service, w.human), {
        authorId: w.human,
        text: '@ana and the styles?',
      });
      runner.release(w.ana);
      await untilHeld(runner, w.ana);
      runner.releaseAll();
      await w.service.triggersIdle();
      return allLines(w);
    },
    lines: [],
  },
  {
    case: 'the agent left the room while its message waited (before any turn)',
    drive: async () => {
      const runner = gatedRunner();
      const w = open(runner);
      const other = w.service.createRoom(
        { kind: 'channel', title: 'Styles', members: [], agentPaths: ['/agents/ana'] },
        viewerOf(w.service, w.human)
      );
      personAsksAna(w);
      await untilHeld(runner, w.ana);
      w.service.post(other.id, viewerOf(w.service, w.human), {
        authorId: w.human,
        text: '@ana and the styles?',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      w.service.removeMember(other.id, viewerOf(w.service, w.human), w.ana);
      runner.releaseAll();
      await w.service.triggersIdle();
      return w.service
        .listEntries(other.id, viewerOf(w.service, w.human), { limit: 200 })
        .filter((entry) => entry.kind === 'notice')
        .map((entry) => entry.body.notice ?? 'unknown');
    },
    lines: ['agent_left'],
  },
  {
    case: 'every entry was refused (an agent loop past its repeat limit, before any turn)',
    drive: async () => {
      const w: Wired = open(
        scriptedRunner((request) =>
          request.authorId === w.ana ? '@bo over to you' : '@ana back to you'
        )
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return allLines(w).filter((line) => line === 'cascade_stopped');
    },
    lines: ['cascade_stopped'],
  },
  {
    case: 'the room is out of automatic turns this hour (before any turn)',
    drive: async () => {
      const w = open(
        scriptedRunner(() => 'green'),
        { maxAutomaticTurnsPerRoomPerHour: 0 }
      );
      personAsksAna(w);
      await w.service.triggersIdle();
      return allLines(w);
    },
    lines: ['budget_reached'],
  },
  {
    case: "the agent's room session could not be bound (before any turn)",
    drive: async () => {
      const w = open(scriptedRunner(() => 'green'));
      vi.spyOn(w.harness.store, 'bindRoomSession').mockImplementation(() => {
        throw new Error('SQLITE_BUSY: database is locked');
      });
      personAsksAna(w);
      await w.service.triggersIdle();
      return linesAboutAna(w);
    },
    lines: ['agent_unavailable'],
  },
];

describe('the parity table: the lines a room writes for every ending (T10a)', () => {
  it.each(ROWS.map((row) => [row.case, row] as const))('%s', async (_case, row) => {
    expect(await row.drive()).toEqual(row.lines);
  });
});
