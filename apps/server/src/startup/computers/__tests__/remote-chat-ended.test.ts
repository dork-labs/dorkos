/**
 * @vitest-environment node
 *
 * A chat that ends takes its work on another computer with it (spec
 * `space-computer-contract` §5.2, §5.6 item 5; step W17, R4): a run waiting
 * for its restarted computer ends at the next status, whatever that computer
 * still owes, and a background copy is dropped, as a pause of its agent drops
 * it. The real room store ends the chat; the real run record and rules copies
 * read it.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, roomSessions, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { RulesRequestFrameSchema, readRulesCopy } from '@dorkos/shared/wire/rules';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { homeComputers } from '../../../services/core/hub-relay/index.js';
import {
  HomeRules,
  type BackgroundCopyEvent,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { RULES } from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { chatMarksKept } from '../remote-chat-marks.js';
import { reconcileRemoteRuns } from '../remote-reconcile.js';
import { remoteRenewals } from '../remote-renewals.js';

const COMPUTER = 'chat-ended-computer';
const RECORD = '01KJXYKJYW4N8QGQ5W4GB6YH07';
const EARLIER = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a77';
const ROOM = 'room-made-up-ended';
const { privateKey } = generateKeyPairSync('ed25519');

let db: Db;
let rooms: RoomStore;
let paused: boolean;
let statusSeq = 0;

beforeEach(() => {
  db = createTestDb();
  setChatTurnRecordDb(db);
  paused = false;
  installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => undefined, paused: () => paused }));
  const at = new Date().toISOString();
  rooms = new RoomStore(db);
  rooms.createRoom(
    { id: ROOM, kind: 'channel', slug: 'made-up', title: 'Made up', topic: null, createdAt: at },
    [{ authorId: AGENT, responseMode: 'always', joinedAt: at }]
  );
  db.insert(roomSessions)
    .values({ roomId: ROOM, authorId: AGENT, sessionId: CHAT, createdAt: at })
    .run();
});
afterEach(() => {
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setChatTurnRecordDb(undefined);
});

const endChat = (): void => {
  rooms.updateRoom(ROOM, { archived: true });
};
const pauseAgent = (): void => {
  paused = true;
};
const read = (runId: string) => getRunRecord()!.store.get(runId)!;

/** A run of the chat in its room seat, owned by the computer's earlier boot. */
function awaitingRun(status: 'starting' | 'running'): string {
  const { store } = getRunRecord()!;
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, ownerEpoch: remoteRunOwner(`dork:host:${RECORD}`, EARLIER) })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** The restarted computer's status, applied as startup applies one. */
function status(owed: string[]): void {
  homeComputers.reports.apply(
    COMPUTER,
    `01KJXYKJYW4N8QGQ5W4GB6Y${String(++statusSeq).padStart(3, '0')}`,
    {
      bootId: BOOT,
      held: [],
      owed,
      owedMore: false,
      chats: [],
      facts: [],
      factsMore: false,
      asks: [],
      runtimes: [],
      outboxFull: false,
    }
  );
  reconcileRemoteRuns(RECORD, COMPUTER);
}

describe('R4: a run waiting for its computer when its chat ends', () => {
  it('waits while the chat goes on, then ends stopped at the next status, facts still owed', () => {
    const runId = awaitingRun('running');
    status([runId]);
    expect(read(runId).status).toBe('running');
    endChat();
    status([runId]);
    expect(read(runId)).toMatchObject({ status: 'ended', ending: 'stopped' });
    // Decided, so nothing continues it in a chat that is over.
    expect(read(runId).recoveryDecidedAt).not.toBeNull();
    // What it read may be among what is owed.
    expect(chatMarksKept(CHAT)).toMatchObject({ outsider: true });
  });

  it('is cancelled, never put back in line, when it had not started', () => {
    const runId = awaitingRun('starting');
    endChat();
    status([]);
    expect(read(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'chat_ended' },
    });
  });
});

describe('§5.6 item 5: a background copy when its chat ends or its agent is paused', () => {
  let sent: string[];
  let events: BackgroundCopyEvent[];
  let home: HomeRules;
  const channel: RulesChannel = {
    computerId: COMPUTER,
    async sendControl(_features, encode, parse) {
      const { request } = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      sent.push(request.op);
      if (request.op !== 'rules.put') return { ok: true, body: parse({ runId: request.runId }) };
      const copy = readRulesCopy(new TextEncoder().encode(request.copy));
      if (!copy.ok) throw new Error(copy.reason);
      const { runId, version } = copy.copy;
      return { ok: true, body: parse({ runId, version }) };
    },
  };

  beforeEach(async () => {
    sent = [];
    events = [];
    let version = 0;
    home = new HomeRules({
      builder: { rules: () => RULES },
      lease: { leftMs: () => 300_000 },
      versions: { next: () => (version += 1) },
      sign: (data) => sign(null, data, privateKey),
    });
    home.onBackground((event) => events.push(event));
    const { store } = getRunRecord()!;
    const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    const base = { computerId: COMPUTER, agentId: AGENT, runId: run.id, sessionId: CHAT };
    await home.putRules(channel, { ...base, phase: 'turn' });
    await home.endTurn(channel, { ...base, phase: 'turn' }, { backgroundWorkIds: ['bash-1'] });
    sent = [];
  });

  /** A status answer's renewals, then what the status sends, as the home does them. */
  async function nextStatus(): Promise<number> {
    const renewed = remoteRenewals({ home, prune: () => {} })(COMPUTER).length;
    await home.dropExpired(channel);
    return renewed;
  }

  it('is renewed while the chat goes on', async () => {
    expect(await nextStatus()).toBe(1);
    expect(sent).toEqual([]);
  });

  it.each([
    ['chat_ended', endChat],
    ['paused', pauseAgent],
  ] as const)('is dropped once, and written down, when %s', async (why, end) => {
    end();
    expect(await nextStatus()).toBe(0);
    expect(sent).toEqual(['rules.drop']);
    expect(events.at(-1)).toMatchObject({ kind: 'dropped', why });
    expect(await nextStatus()).toBe(0);
    expect(sent).toEqual(['rules.drop']);
  });
});
