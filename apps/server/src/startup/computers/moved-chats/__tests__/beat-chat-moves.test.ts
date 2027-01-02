/**
 * @vitest-environment node
 *
 * An agent's heartbeats after it moved to another computer (spec
 * `space-computer-contract` §9; step W20): one new beat chat, reused for the
 * rest of the day, no looser than the day's earlier ones, and marked by what it
 * reads. The real runner over the real placements, bindings and chat rows; only
 * the turn itself is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents, eq, heartbeatBeats, sessionMetadata, type Db } from '@dorkos/db';
import { READ_ONLY_LEVEL, type DeclaredModes } from '@dorkos/shared/permission-semantics';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { createTestDb } from '@dorkos/test-utils/db';
import { noteReadMark } from '../../../../services/core/turn-power/live-outsider-turns.js';
import type {
  BeatLaunchRequest,
  BeatTurnLauncher,
} from '../../../../services/heartbeats/beat-launch.js';
import type { OpenRaise } from '../../../../services/heartbeats/beat-prompt.js';
import { BeatRunner, type BeatAgent } from '../../../../services/heartbeats/beat-runner.js';
import { endBeatTurn, resetBeatTurns } from '../../../../services/heartbeats/beat-turns.js';
import { HeartbeatStore } from '../../../../services/heartbeats/heartbeat-store.js';
import type { BeatChatPlaces } from '../../../../services/heartbeats/moved-chat/moved-beat-chat.js';
import { holdMarkedRoomRaises } from '../../../../services/heartbeats/raises/marked-room-raises.js';
import { AccountIds } from '../../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../../services/record/audit/audit-trail.js';
import { ChatComputerBindings } from '../../../../services/runs/remote-runs/chat-bindings.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
} from '../../../../services/space-computers/index.js';
import { heartbeatTurnMarks } from '../../../steps/capability-wiring/heartbeat-turn-marks.js';
import { createBeatChatPlaces } from '../beat-chat-places.js';
import { runStartSources } from '../../remote-hand-over.js';

const MONDAY_10AM = Date.parse('2026-10-12T14:00:00Z');
const HOURS = resolveWorkingHours({ timezone: 'America/New_York', workingHours: null });
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const juno: BeatAgent = {
  id: AGENT,
  name: 'Juno',
  runtime: 'claude-code',
  projectPath: '/projects/juno',
};
const EDITS_ASK = { asks: 'when-risky', reach: 'edit' } as const;
const ASKS_FIRST = { asks: 'always', reach: 'edit' } as const;
/** Two runtimes whose modes share no name. */
const MODES: Record<string, DeclaredModes> = {
  'claude-code': {
    values: [
      { id: 'free', asks: 'never', reach: 'everything' },
      { id: 'careful', ...EDITS_ASK },
    ],
  } as never,
  codex: { values: [{ id: 'ask-first', ...ASKS_FIRST }] } as never,
};

let db: Db;
let garage: string;
let rented: string;
let sent: BeatLaunchRequest[];
let openRaises: OpenRaise[];
/** What the next beat's turn does before it ends. */
let during: (request: BeatLaunchRequest) => void;
let ids = 0;

const link = (name: string) =>
  installSpaceComputerStore(db).createLinked({
    channelComputerId: `box-${name}`,
    name,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;
/** The agent is now on a computer, or on this home. */
const place = (hostId: string | null) =>
  hostId === null
    ? new PlacementSync(db).unplace(AGENT)
    : new PlacementSync(db).place(AGENT, hostId, new Date().toISOString());
/** A person sets the mode of the day's first beat chat. */
const setMode = (permissionMode: string) =>
  db
    .update(sessionMetadata)
    .set({ permissionMode })
    .where(eq(sessionMetadata.sessionId, sent[0]!.sessionId))
    .run();

/** Takes a beat's turn as its first start does: on the agent's computer, with a row for its chat. */
const launcher: BeatTurnLauncher = {
  async launch(request) {
    sent.push(request);
    const { sessionId, runtime } = request;
    const at = new PlacementSync(db).placement(AGENT);
    const bindings = new ChatComputerBindings(db);
    if (at && !bindings.get(sessionId)) {
      const hostId = hostRefOf(at.hostId);
      bindings.bind({
        sessionId,
        hostId,
        agentId: AGENT,
        runtimeType: runtime,
        boundAt: 'x',
      } as never);
    }
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: at ? `remote:${at.hostId}:${runtime}` : runtime,
        agentPath: juno.projectPath,
        createdAt: new Date().toISOString(),
      } as never)
      .onConflictDoNothing()
      .run();
    queueMicrotask(() => {
      during(request);
      const turn = { sessionId, agentPath: juno.projectPath };
      const port = { ...heartbeatTurnMarks, teamOnly: () => true };
      const { marked } = holdMarkedRoomRaises({ summary: 'Checked.' }, turn, port);
      endBeatTurn(sessionId, { summary: 'Checked.' }, marked);
      request.onSettled('ok');
    });
    return { status: 'started', sessionId };
  },
  isBusy: () => false,
  lastError: () => null,
  rename: async () => undefined,
};

/** One beat with work to do, by a runner just built, as after a restart of the home. */
async function beat(over: { runtime?: string; chatPlaces?: BeatChatPlaces } = {}) {
  const agent = { ...juno, runtime: over.runtime ?? juno.runtime };
  vi.setSystemTime(Date.now() + 60_000);
  const runner = new BeatRunner({
    store: new HeartbeatStore(db),
    agents: { list: () => [agent], get: () => agent },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => HOURS,
    gatherers: {
      addressed: async () => [
        {
          gatherer: 'addressed',
          key: 'room-entry:e1',
          summary: 'Someone wrote to you directly (room r1).',
          at: new Date().toISOString(),
          signal: 'unanswered',
        },
      ],
    },
    chatPlaces:
      over.chatPlaces ?? createBeatChatPlaces(db, undefined, (type) => MODES[type], Date.now),
    todoPromises: { list: () => [] },
    launcher,
    outbox: {
      accept: async ({ raises }) => raises.length,
      resolve: () => undefined,
      openRaises: () => openRaises,
      raiseFailing: async () => undefined,
      deliverReport: async () => undefined,
    },
    readHeartbeat: async () => ({ kind: 'absent' }),
    random: () => 0.5,
    mintId: () => `id-${++ids}`,
  });
  await runner.wake(AGENT, { wake: 'event:room-mention' });
  resetBeatTurns();
  return sent.at(-1);
}
/** The day's chats in the order they were opened, one entry a beat: 1, 2, 2… */
const chats = () => {
  const order = [...new Set(sent.map((request) => request.sessionId))];
  return sent.map((request) => order.indexOf(request.sessionId) + 1);
};
const beats = () => db.select().from(heartbeatBeats).all();

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY_10AM, toFake: ['Date'] });
  db = createTestDb();
  garage = link('Garage box');
  rented = link('Rented box');
  runStartSources(db, {} as never);
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  sent = [];
  openRaises = [];
  during = () => undefined;
  ids = 0;
});
afterEach(() => {
  resetAuditTrail();
  resetBeatTurns();
  vi.useRealTimers();
  db.$client.close();
});

describe('the beat chat of an agent that moved', () => {
  it('is one new chat on every move, away, on and home, and the day’s later beats reuse it', async () => {
    await beat();
    for (const next of [garage, rented, null]) {
      place(next);
      await beat();
      await beat();
    }
    expect(chats()).toEqual([1, 2, 2, 3, 3, 4, 4]);
  });

  it('is still the old one while the move is under way', async () => {
    place(garage);
    await beat();
    new MoveStore(db).begin({
      agentId: AGENT,
      fromHostId: garage,
      toHostId: rented,
      askedBy: 'acct_made_up',
    });
    await beat();
    expect(chats()).toEqual([1, 1]);
  });

  it.each(['staysBehind', 'heldTo'] as const)(
    'starts nothing when %s cannot be read, and the beat says why',
    async (broken) => {
      await beat();
      const chatPlaces: BeatChatPlaces = {
        staysBehind: () => false,
        heldTo: () => undefined,
        [broken]: () => {
          throw new Error('The placement could not be read.');
        },
      };
      await beat({ chatPlaces });
      expect(sent).toHaveLength(1);
      const reasons = db
        .select()
        .from(auditEvents)
        .all()
        .map((row) => row.reason);
      expect(reasons).toContain('The placement could not be read.');
    }
  );
});

describe('the level of a beat after a move', () => {
  it('stays at the stricter mode of the day’s earlier chat, on every beat of the day', async () => {
    await beat();
    setMode('careful');
    place(garage);
    expect((await beat())?.permissionCeiling).toMatchObject(EDITS_ASK);
    expect((await beat())?.permissionCeiling).toMatchObject(EDITS_ASK);
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    expect((await beat())?.permissionCeiling).toBeUndefined();
  });

  it('reads the mode by the runtime its own chat ran on, here or there', async () => {
    place(garage);
    await beat({ runtime: 'codex' });
    setMode('ask-first');
    place(null);
    expect((await beat())?.permissionCeiling).toMatchObject(ASKS_FIRST);
  });

  it('is the strictest there is when the earlier mode cannot be read', async () => {
    await beat();
    setMode('a-mode-nobody-declares');
    place(garage);
    expect((await beat())?.permissionCeiling).toEqual(READ_ONLY_LEVEL);
  });

  it('is not held by the day’s other chats while the agent stays where it is', async () => {
    await beat();
    setMode('careful');
    // Its account ran out, so the day went on in a second chat.
    new HeartbeatStore(db).patchState(AGENT, { beatChatId: null });
    expect((await beat())?.permissionCeiling).toBeUndefined();
    expect(chats()).toEqual([1, 2]);
  });
});

describe('the marks of a beat after a move', () => {
  it('start clean when nothing it reads is marked', async () => {
    await beat();
    place(garage);
    expect((await beat())?.carriedMarks).toBeUndefined();
  });

  it('carry on from a line of an earlier beat whose tool call elsewhere read outside words', async () => {
    place(garage);
    during = ({ sessionId }) => noteReadMark(sessionId, juno.projectPath, { kind: 'unknown' });
    await beat();
    during = () => undefined;
    openRaises = [{ key: 'invoice:acme', text: 'Acme is late.', beatId: beats()[0]!.id }];
    place(rented);
    const next = await beat();
    expect(chats()).toEqual([1, 2]);
    expect(next?.carriedMarks).toEqual({ outsider: true });
  });

  it('count a line with no mark on record as marked', async () => {
    await beat();
    db.update(heartbeatBeats).set({ marked: null }).run();
    openRaises = [{ key: 'invoice:acme', text: 'Acme is late.', beatId: beats()[0]!.id }];
    place(garage);
    expect((await beat())?.carriedMarks).toEqual({ outsider: true });
  });
});
