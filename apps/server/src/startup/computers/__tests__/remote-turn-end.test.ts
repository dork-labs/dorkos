/**
 * @vitest-environment node
 *
 * A remote turn's end and its background copy (spec `space-computer-contract`
 * §5.6; step W17, G13, C5, C10): the copy names the items the run registered
 * while it ran, at its level and marks as the turn ended; a lowered level
 * reaches it at once; one item stopped re-signs it without that item; the
 * deadline on the home's steady clock ends it with `rules.drop`, whatever
 * `deadlineMs` the computer holds; an earlier boot's end signs nothing.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { RulesRequestFrameSchema, readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { SESSIONS } from '../../../config/constants.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { buildTurnRules } from '../../../services/core/turn-power/turn-rules/builder.js';
import {
  HomeRules,
  type BackgroundCopyEvent,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { RemoteRunRules } from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { createRecordWriters } from '../../../services/runs/records/index.js';
import { remoteFactsOver } from '../../../services/runs/remote-runs/__tests__/remote-fact-fakes.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { RunStore, type TurnRun } from '../../../services/runs/run-store.js';
import { createTurnUsageStore } from '../../../services/runs/turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { createWireReceiver } from '../../../services/runs/wire-receipts/wire-receiver.js';
import { stopBackground } from '../remote-renewals.js';
import { recordBackgroundCopy, remoteTurnEnd } from '../remote-turn-end.js';

const homeKey = generateKeyPairSync('ed25519');
const COMPUTER = 'cmp-otter';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a01';
const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const FULL = levelOfMode(MODES, 'bypassPermissions')!;
const ASK = levelOfMode(MODES, 'default')!;

let sent: { op: string; runId: string; copy?: RulesCopy }[];
let channel: RulesChannel;
let home: HomeRules;
let kept: RemoteRunRules;
let events: BackgroundCopyEvent[];
let level: TurnPermissionLevel;
let now: number;
let items: string[];
let boot: string;
/** What a read of the agent's level waits for; nothing, unless a test holds it. */
let levelRead: Promise<void>;

beforeEach(async () => {
  sent = [];
  events = [];
  level = FULL;
  now = 0;
  items = ['bash-1', 'bash-2'];
  boot = BOOT;
  levelRead = Promise.resolve();
  channel = {
    computerId: COMPUTER,
    async sendControl(_features, encode, parse) {
      const frame = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      const request = frame.request as { op: string; runId: string; copy?: string };
      if (request.op !== 'rules.put') {
        sent.push({ op: request.op, runId: request.runId });
        return { ok: true, body: parse({ runId: request.runId }) };
      }
      const read = readRulesCopy(new TextEncoder().encode(request.copy!));
      if (!read.ok) throw new Error(read.reason);
      sent.push({ op: 'rules.put', runId: request.runId, copy: read.copy });
      return { ok: true, body: parse({ runId: request.runId, version: read.copy.version }) };
    },
  };
  let version = 0;
  kept = new RemoteRunRules({
    build: (input) => buildTurnRules({ ...input, chatIds: [input.sessionId] }),
    rules: () => home,
    channel: () => channel,
    levelOf: async () => {
      await levelRead;
      return level;
    },
  });
  home = new HomeRules(
    {
      builder: { rules: (run) => kept.signRules(run) },
      versions: { next: () => (version += 1) },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, homeKey.privateKey),
    },
    () => now
  );
  home.onBackground((event) => events.push(event));
  kept.keep(RUN, { computerId: COMPUTER, sessionId: CHAT, agentId: AGENT });
  await kept.readLevel(RUN);
  await home.putRules(channel, {
    computerId: COMPUTER,
    agentId: AGENT,
    runId: RUN,
    sessionId: CHAT,
    phase: 'turn',
  });
});

/** The ended fact arrives from `bootId`. */
async function turnEnds(
  bootId = BOOT,
  marks?: { outsider?: true },
  endingDetail: TurnRun['endingDetail'] = {}
): Promise<void> {
  remoteTurnEnd({
    home,
    kept,
    channelOf: () => channel,
    bootOf: () => boot,
    itemsOf: () => items,
    marksOf: () => marks,
  })({ id: RUN, endingDetail } as TurnRun, { hostId: HOST, bootId });
  await new Promise((resolve) => setImmediate(resolve));
}

/** Hold each read of the agent's level from now, until the returned call lets it go. */
function holdLevelRead(): () => void {
  let go!: () => void;
  levelRead = new Promise((resolve) => (go = resolve));
  return go;
}

const lastPut = () => sent.filter((one) => one.op === 'rules.put').at(-1)!.copy!;

describe('a remote turn’s end (G13)', () => {
  it('signs a background copy naming the run’s registered items, with marks raised during it, and writes it down', async () => {
    await turnEnds(BOOT, { outsider: true });
    const copy = lastPut();
    expect(copy).toMatchObject({ phase: 'background', backgroundWorkIds: ['bash-1', 'bash-2'] });
    expect(copy.deadlineMs).toBe(SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS);
    expect(copy.rules.marks.outsider).toBe(true);
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'signed',
        runId: RUN,
        backgroundWorkIds: ['bash-1', 'bash-2'],
      }),
    ]);
  });

  it('drops the copy when the run registered nothing, saying why (C5)', async () => {
    items = [];
    await turnEnds();
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events).toEqual([expect.objectContaining({ kind: 'dropped', why: 'no_items' })]);
  });

  it('signs nothing for an end from an earlier boot: its work died with it', async () => {
    boot = '01KJXYKJYW4N8QGQ5W4GB6YB02';
    await turnEnds(BOOT);
    expect(lastPut().phase).toBe('turn');
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
  });

  it('a lowered level reaches the background copy at once', async () => {
    await turnEnds();
    level = ASK;
    expect(await kept.agentChanged(AGENT)).toEqual([RUN]);
    expect(lastPut()).toMatchObject({ phase: 'background' });
    expect(lastPut().rules.level).not.toEqual(
      sent.filter((one) => one.op === 'rules.put')[1]!.copy!.rules.level
    );
  });

  it('a level lowered while the turn ends reaches the background copy, never a turn’s copy again', async () => {
    const read = holdLevelRead();
    const changing = kept.agentChanged(AGENT);
    await turnEnds();
    expect(lastPut().phase).toBe('background');
    const before = sent.length;
    level = ASK;
    read();
    expect(await changing).toEqual([RUN]);
    expect(sent.slice(before)).toEqual([
      expect.objectContaining({
        op: 'rules.put',
        copy: expect.objectContaining({
          phase: 'background',
          backgroundWorkIds: ['bash-1', 'bash-2'],
        }),
      }),
    ]);
  });

  it('a level lowered while a turn with no background work ends sends no copy after the drop', async () => {
    items = [];
    const read = holdLevelRead();
    const changing = kept.agentChanged(AGENT);
    await turnEnds();
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    level = ASK;
    read();
    expect(await changing).toEqual([]);
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(home.views.live(RUN)).toBeNull();
  });

  it('one item stopped re-signs it without that item, and the last stopped drops it (C10)', async () => {
    await turnEnds();
    await home.itemStopped(channel, RUN, 'bash-1');
    expect(lastPut().backgroundWorkIds).toEqual(['bash-2']);
    await home.itemStopped(channel, RUN, 'bash-2');
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events.at(-1)).toMatchObject({ kind: 'dropped', why: 'items_stopped' });
  });

  it('an item stopped while the turn still ran is never named by its background copy', async () => {
    await home.itemStopped(channel, RUN, 'bash-1');
    expect(sent).toHaveLength(1);
    await turnEnds();
    expect(lastPut().backgroundWorkIds).toEqual(['bash-2']);
  });

  it('every item stopped while the turn still ran leaves no background copy', async () => {
    await home.itemStopped(null, RUN, 'bash-1');
    await home.itemStopped(channel, RUN, 'bash-2');
    await turnEnds();
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events).toEqual([expect.objectContaining({ kind: 'dropped', why: 'items_stopped' })]);
  });

  it('an item stopped while the computer is away is in no renewal, and the last is dropped on return', async () => {
    await turnEnds();
    const before = sent.length;
    await home.itemStopped(null, RUN, 'bash-1');
    const [renewal] = home.renewalsFor(COMPUTER);
    const read = readRulesCopy(new TextEncoder().encode(renewal!.copy));
    expect(read.ok && read.copy.backgroundWorkIds).toEqual(['bash-2']);
    await home.itemStopped(null, RUN, 'bash-2');
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
    expect(sent).toHaveLength(before);
    await home.dropExpired(channel);
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
  });

  it('the deadline on the home’s clock ends it with rules.drop, and nothing renews it', async () => {
    await turnEnds();
    // Renewed with each status while time is left, the last for the second that is.
    for (let at = 120_000; at < SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS; at += 120_000) {
      now = at;
      expect(home.renewalsFor(COMPUTER)).toHaveLength(1);
    }
    now = SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS + 1;
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
    await home.dropExpired(channel);
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events.at(-1)).toMatchObject({ kind: 'dropped', why: 'deadline' });
    // Sent once, not again with the next status.
    await home.dropExpired(channel);
    expect(sent.filter((one) => one.op === 'rules.drop')).toHaveLength(1);
  });

  it('a stop after the turn ended drops the copy at once, and nothing renews it', async () => {
    await turnEnds();
    stopBackground(home, () => channel)(RUN, 'stopped');
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events.at(-1)).toMatchObject({ kind: 'dropped', why: 'stopped' });
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
  });

  it('writes one audit row that says a stop ended the copy', async () => {
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    home.onBackground(recordBackgroundCopy);
    await turnEnds();
    stopBackground(home, () => channel)(RUN, 'stopped');
    await new Promise((resolve) => setImmediate(resolve));
    resetAuditTrail();
    const rows = db.$client
      .prepare('select action, outcome, target_id, reason from audit_events')
      .all() as Record<string, string>[];
    expect(rows.filter((row) => row.action === 'hub.relay.rules.background_dropped')).toEqual([
      {
        action: 'hub.relay.rules.background_dropped',
        outcome: 'ok',
        target_id: RUN,
        reason: 'stopped',
      },
    ]);
  });

  it('a stop while the computer is away is sent when it is back, and nothing renews the copy', async () => {
    await turnEnds();
    stopBackground(home, () => null)(RUN, 'stopped');
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
    expect(sent.at(-1)!.op).toBe('rules.put');
    await home.dropExpired(channel);
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
  });

  it('a turn a stop was asked of leaves no background copy', async () => {
    await turnEnds(BOOT, undefined, {
      stopRequests: [{ at: '2026-12-24T12:00:00Z', via: 'stop' }],
    });
    expect(sent.at(-1)).toEqual({ op: 'rules.drop', runId: RUN });
    expect(events).toEqual([expect.objectContaining({ kind: 'dropped', why: 'stopped' })]);
  });

  it('goes from the computer’s own report of an item to a signed copy that names it', async () => {
    const db = createTestDb();
    const store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
    store.create({ id: RUN, chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    db.update(turnRuns)
      .set({ status: 'running', agentId: AGENT, ownerEpoch: remoteRunOwner(HOST, BOOT) })
      .where(eq(turnRuns.id, RUN))
      .run();
    const work = createRunBackgroundWork(db, store);
    const receiver = createWireReceiver({
      db,
      store,
      writers: createRecordWriters({ work, store }),
      facts: remoteFactsOver(store, {
        turnEnded: remoteTurnEnd({
          home,
          kept,
          channelOf: () => channel,
          bootOf: () => boot,
          itemsOf: (runId) => work.unstoppedOf(runId),
          marksOf: () => undefined,
        }),
      }),
      usage: createTurnUsageStore(db, store),
    });
    const report = (body: object) =>
      receiver.receive({ id: ulid(), bootId: BOOT, ...body } as never, { hostId: HOST });
    report({
      op: 'records.put',
      record: {
        kind: 'background_work_registered',
        actor: { kind: 'agent', agentId: AGENT },
        at: Date.now(),
        runId: RUN,
        backgroundWorkId: 'bash-9',
        workKind: 'bash',
        label: 'Build',
        startedAt: Date.now(),
      },
    });
    report({ op: 'run.fact', fact: { kind: 'ended', runId: RUN, ending: 'completed' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(lastPut()).toMatchObject({ phase: 'background', backgroundWorkIds: ['bash-9'] });
  });
});
