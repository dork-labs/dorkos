/**
 * The answer to an approval whose chat stays on the computer its agent left
 * (spec `space-computer-contract` §9; step W20): from the person's answer, over
 * the real approvals and run record, to one card that says what became of it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  approvals as approvalRows,
  auditEvents,
  eq,
  sql,
  turnEffects,
  turnRuns,
  type Db,
} from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../../core/approvals/approval-service.js';
import { BINDING } from '../../../core/approvals/__tests__/approval-service.fixtures.js';
import { startApprovalVerdictDelivery } from '../../../core/approvals/approval-verdict-delivery.js';
import { createUntoldAnswers } from '../../../core/approvals/retirement/untold-answers.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { WAKE_NOT_DELIVERED_ENTRIES } from '../../effects/wake-not-delivered.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const [HOST, OTHER] = ['H01', 'H02'].map((id) => `dork:host:01KJXYKJYW4N8QGQ5W4GB6Y${id}`);
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const HOUR = 60 * 60_000;

let db: Db;
let clock: number;
let record: RunRecord;
let approvals: ApprovalService;
let resolved: { approvalId: string; outcome: string }[];
let stops: (() => void)[];

/** This process's run record over the database, whose chat stays on a computer its agent left. */
function boot(epoch: string): RunRecord {
  const remote = {
    placementOf: () => ({ hostId: OTHER!, computerId: 'c2', moving: false }),
    bindingOf: () => ({ hostId: HOST, agentId: AGENT }),
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat: () => AGENT,
    queue: new RemoteChatQueue(db),
    stateOf: () => ({ present: false, agreed: [], bootId: null, outboxFull: false }),
    untoldAnswers: createUntoldAnswers(db, (line) => void recordAudit(line)),
  } as unknown as RemoteStartDeps;
  return createRunRecord(db, { epoch, ownerHolds: () => true, now: () => clock, remote });
}

beforeEach(() => {
  db = createTestDb();
  clock = Date.now();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'demo-install', readOwnerAccount: () => null }),
  });
  record = boot('boot-1');
  approvals = new ApprovalService(db, {
    describeCapability: () => ({ title: 'Remove a package', tier: 'destructive' }),
  });
  resolved = [];
  stops = [
    startApprovalVerdictDelivery(approvals, (request, claim) => record.wake(request, claim)),
    eventFanOut.subscribe((name, data) => {
      if (name === 'approval_resolved') resolved.push(data as (typeof resolved)[number]);
    }),
  ];
});
afterEach(() => {
  for (const stop of stops) stop();
  resetAuditTrail();
  vi.restoreAllMocks();
  db.$client.close();
});

/** An approval the chat asked for. */
const ask = (binding = BINDING) =>
  approvals.request({
    ...binding,
    summary: 'Remove it',
    wholeRequest: { arguments: {} },
    requestingSession: { sessionId: CHAT },
  });

/** The worker's passes: the wake makes its run, and the run is let go. */
async function pass(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    clock += 60_000;
    await record.worker.runOnce();
  }
}

const cards = () =>
  db
    .select()
    .from(turnEffects)
    .where(sql`${turnEffects.kind} = 'notify_person'`)
    .all()
    .map((row) => JSON.parse(row.payloadJson) as { approvalId: string; ended: string });
const row = (id: string) => db.select().from(approvalRows).where(eq(approvalRows.id, id)).get()!;
const audited = () =>
  db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.action, 'approval.untold'))
    .all()
    .map((event) => event.targetId);
const runs = () => db.select().from(turnRuns).all();

it('spends a yes nobody used, and says nothing ran', async () => {
  const { approvalId, token } = ask();
  approvals.grant(approvalId);
  await pass();

  expect(runs()).toHaveLength(1);
  expect(cards()).toEqual([
    expect.objectContaining({ approvalId, title: 'Remove a package', ended: 'unused' }),
  ]);
  expect(row(approvalId).notifiedAt).not.toBeNull();
  expect(resolved.map((one) => one.outcome)).toEqual(['granted', 'consumed']);
  expect(audited()).toEqual([approvalId]);
  // A second try with the spent yes gets nothing, and neither does a new token for it.
  expect(approvals.consume(token, BINDING).outcome).toBe('consumed');
  expect(approvals.reissue(BINDING)).toBeUndefined();
});

it('never says nothing ran of a yes that was used just before', async () => {
  const { approvalId, token } = ask();
  approvals.grant(approvalId);
  expect(approvals.consume(token, BINDING).outcome).toBe('granted');
  await pass();
  expect(cards()).toEqual([expect.objectContaining({ approvalId, ended: 'granted' })]);
});

it('leaves the yes on an agent’s own raise alone, for the yes itself runs it', async () => {
  const { approvalId } = ask({ ...BINDING, capabilityId: 'agent-raise.relay.binding' });
  approvals.grant(approvalId);
  await pass();
  expect(cards()).toEqual([expect.objectContaining({ approvalId, ended: 'granted' })]);
  expect(row(approvalId).consumedAt).toBeNull();
});

it.each([
  ['a no', 'denied', (id: string): void => void approvals.deny(id)],
  [
    'an approval nobody answered',
    'expired',
    (id: string) => {
      db.update(approvalRows)
        .set({ expiresAt: new Date(clock - HOUR).toISOString() })
        .where(eq(approvalRows.id, id))
        .run();
      approvals.sweepExpired();
    },
  ],
  [
    'an action renamed after a yes',
    'renamed',
    (id: string) => {
      stops.shift()!();
      approvals.grant(id);
      stops.unshift(
        startApprovalVerdictDelivery(approvals, (request, claim) => record.wake(request, claim))
      );
      approvals.retireRenamedActions([BINDING.capabilityId]);
    },
  ],
] as const)('tells how %s ended', async (_what, ended, end) => {
  const { approvalId } = ask();
  end(approvalId);
  await pass();
  expect(cards()).toEqual([expect.objectContaining({ approvalId, ended })]);
  expect(audited()).toEqual([approvalId]);
});

it('gives each approval its own card', async () => {
  const ids = [ask(), ask({ ...BINDING, inputHash: 'another-input' })].map((one) => one.approvalId);
  for (const id of ids) approvals.grant(id);
  await pass();
  expect(cards().map((card) => card.approvalId)).toEqual(ids);
});

it('keeps the yes unspent and the answer owed when the card cannot be saved', async () => {
  const { approvalId } = ask();
  approvals.grant(approvalId);
  const insert = record.effects.insert.bind(record.effects);
  const failing = vi
    .spyOn(record.effects, 'insert')
    .mockImplementation((effect): ReturnType<typeof insert> => {
      if (effect.kind === 'notify_person') throw new Error('disk full');
      return insert(effect);
    });
  await pass();
  expect(row(approvalId).consumedAt).toBeNull();
  expect(runs()).toEqual([expect.objectContaining({ status: 'queued' })]);
  expect([cards(), audited()]).toEqual([[], []]);
  expect(resolved.map((one) => one.outcome)).toEqual(['granted']);

  failing.mockRestore();
  clock += HOUR;
  await pass();
  expect(cards()).toEqual([expect.objectContaining({ approvalId, ended: 'unused' })]);
});

it('tells of it once when the server restarts in between', async () => {
  const { approvalId } = ask();
  approvals.grant(approvalId);
  for (const epoch of ['boot-2', 'boot-3']) {
    clock += HOUR;
    record = boot(epoch);
    approvals.releaseStaleVerdictClaims();
    await pass();
  }
  expect(runs()).toHaveLength(1);
  expect(cards()).toHaveLength(1);
  expect(row(approvalId).notifiedAt).not.toBeNull();
});

it.each([
  ['unused', '“Remove a package” was allowed, but nothing ran. Start a new chat.'],
  ['granted', '“Remove a package” was allowed, but the chat wasn’t told. Check whether it ran.'],
  ['denied', '“Remove a package” wasn’t allowed. To carry on, start a new chat.'],
  ['expired', 'Nobody answered “Remove a package” in time. Start a new chat.'],
  ['renamed', '“Remove a package” changed, so its request ended. Start a new chat.'],
] as const)('words the card for an approval that ended %s', (ended, says) => {
  const card = WAKE_NOT_DELIVERED_ENTRIES['wake.expired'];
  const answer = { sessionId: CHAT, approvalId: 'one', title: 'Remove a package', ended };
  const payload = { ...answer, sessionLabel: 'workshop' };
  expect(card.title(payload)).toBe('workshop couldn’t carry on');
  expect(card.body!(payload)).toBe(`Its agent moved. ${says}`);
});
