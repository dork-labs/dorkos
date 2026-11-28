import type { RoomHarness, ScriptedTurnRunner } from './room-test-harness.js';
/**
 * Hand-offs on the outbox worker's lease (spec `turns-survive-restarts` §6.2, §7.3 step 6, §8 K7
 * for `deliver_room_handoff`, DOR-5217). A boot dies after the drafting chat's turn ended, with
 * one hand-off in its room chat's turn and one queued behind it: the queued one is posted once by
 * the next boot, the begun one is `unknown` and `interrupted`, never run again, and the drafting
 * turn ends with the ending `turn_end` reported. Real registry, service, outbox, run record and
 * worker; only the turn runner stands in.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, roomHandoffOutbox, turnEffects, type Db } from '@dorkos/db';
import { mockInterruptReceipt } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../core/capabilities/permission-enforcement.js';
import { composeRegistry } from '../../core/capabilities/index.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import { createRunRecord, type RunRecord } from '../../runs/index.js';
import { RUN_LEASE_MS } from '../../runs/run-store.js';
import { createRoomOutboxLeases } from '../../runs/effects/room-outbox-leases.js';
import { setRoomOutboxOwner } from '../../runs/effects/handlers/room-outboxes.js';
import { EFFECT_LEASE_MS } from '../../runs/effects/worker.js';
import { setOutboxLeases } from '../handoff/outbox/outbox-leases.js';
import { handoffLeaseOwner } from '../handoff/outbox/handoff-lease-owner.js';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import { roomsDomain } from '../room-capabilities.js';
import { agentLookupFor, createRoomHarness, roomVoice } from './room-test-harness.js';
import { recordFixturePublicSource } from './durable-handoff-fixture.js';

const agents = agentLookupFor({
  '/agents/ash': { name: 'ash', displayName: 'Ash', responseMode: 'mention-only' },
});
const ASH: AgentIdentity = {
  agentPath: '/agents/ash',
  displayName: 'Ash',
  createdAt: new Date().toISOString(),
};
const BOOT_A = '01BOOTAAAAAAAAAAAAAAAAAAAA';
const BOOT_B = '01BOOTBBBBBBBBBBBBBBBBBBBB';
const BOOT_C = '01BOOTCCCCCCCCCCCCCCCCCCCC';

let home: string;
let db: Db;
let room: RoomWithRoster;
let ash: string;

/** One process over the one database: its run record, its leases, its room service. */
interface Boot {
  record: RunRecord;
  harness: RoomHarness;
  /** The hand-off turns its room chat took. */
  entered: string[];
}

/** The drafting chat's or the room chat's post, through the real registry. */
async function postAsAsh(boot: Boot, sessionId: string, input: Record<string, unknown>) {
  await recordFixturePublicSource(boot.harness, sessionId, '/agents/ash', input.roomId as string);
  const registry = composeRegistry([roomsDomain], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    roomDeps: { rooms: boot.harness.service },
  });
  return registry.invoke('rooms.post', input, {
    identity: ASH,
    sessionId,
    retryChannel: 'mcp-argument',
  }) as Promise<{ handoffId?: string; handedOff?: boolean }>;
}

/**
 * Start a boot as startup does. Its room chat holds its first hand-off turn open for good when
 * `holdFirst`, as a process that dies mid-turn; otherwise it posts each one.
 */
function bootOf(epoch: string, holdFirst = false): Boot {
  const record = createRunRecord(db, { epoch, ownerHolds: () => true });
  setOutboxLeases(createRoomOutboxLeases(record.effects, epoch));
  const entered: string[] = [];
  const boot = { record, entered } as Boot;
  const runner: ScriptedTurnRunner = {
    turns: [],
    interrupted: [],
    ...roomVoice(),
    interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
    async run(request) {
      const sessionId = request.sessionId ?? 'ash-seat';
      request.onSessionBound(sessionId);
      entered.push(request.prompt);
      if (holdFirst && entered.length === 1) await new Promise<never>(() => {});
      await postAsAsh(boot, sessionId, {
        roomId: room.id,
        text: 'Posted by the room chat.',
        confirm: true,
      });
      return { sessionId, text: null };
    },
  };
  boot.harness = createRoomHarness({ db, agents, runner, operatorName: () => 'Rowan' });
  boot.harness.service.handoffs.initializeDurable(() => {});
  setRoomOutboxOwner(
    'deliver_room_handoff',
    handoffLeaseOwner(boot.harness.service.handoffs, boot.harness.store.handoffOutbox)
  );
  return boot;
}

/** A row and its effect. */
function handoffOf(id: string) {
  return {
    row: db.select().from(roomHandoffOutbox).where(eq(roomHandoffOutbox.id, id)).get(),
    effect: db
      .select()
      .from(turnEffects)
      .where(eq(turnEffects.key, `handoff:${id}`))
      .get(),
  };
}

function ashPosts(boot: Boot): RoomEntry[] {
  return boot.harness.store
    .listEntries(room.id, { limit: 50 })
    .filter((entry) => entry.kind === 'post' && entry.authorId === ash);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'handoff-lease-'));
  vi.stubEnv('DORK_HOME', home);
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-25T09:00:00.000Z'));
  resetFreshnessForTests();
  db = createTestDb();
});

afterEach(() => {
  setOutboxLeases(undefined);
  setRoomOutboxOwner('deliver_room_handoff', undefined);
  vi.useRealTimers();
  resetPermissionGate();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('K7: after turn_end, before the hand-offs settle, the queued one posts once and the begun one is unknown', async () => {
  // Boot A: the drafting chat's turn ended; its first hand-off is in the room chat's turn and
  // its second waits behind it.
  const a = bootOf(BOOT_A, true);
  room = a.harness.service.createRoom(
    { kind: 'channel', title: 'ops', members: [], agentPaths: ['/agents/ash'] },
    a.harness.human
  );
  ash = a.harness.authors.resolveAgent('/agents/ash', 'Ash').id;
  a.harness.store.bindRoomSession(room.id, ash, 'ash-seat', new Date().toISOString());
  let run = a.record.store.create({
    chatKey: 'ash-direct-chat',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  run = a.record.store.move(run, 'starting', a.record.store.lease());
  run = a.record.store.move(run, 'started', { runtime: 'claude-code', runtimeTurnRef: 1 });
  run = a.record.store.move(run, 'running');
  const first = await postAsAsh(a, 'ash-direct-chat', { roomId: room.id, text: 'First draft.' });
  await vi.waitFor(() => expect(a.entered).toHaveLength(1));
  const second = await postAsAsh(a, 'ash-direct-chat', { roomId: room.id, text: 'Second draft.' });
  a.record.store.annotate(run.id, { ending: 'completed' }); // `turn_end`, then the kill
  expect(handoffOf(first.handoffId!)).toMatchObject({
    row: { state: 'running' },
    effect: { state: 'leased', leaseOwner: BOOT_A, delivery: 'once' },
  });
  expect(handoffOf(second.handoffId!)).toMatchObject({
    row: { state: 'queued' },
    effect: { state: 'leased', leaseOwner: BOOT_A, delivery: 'repeatable' },
  });

  // The kill: nothing shuts down, and every lease runs out.
  vi.setSystemTime(Date.now() + Math.max(RUN_LEASE_MS, EFFECT_LEASE_MS) + 1);
  const b = bootOf(BOOT_B);
  await b.record.worker.runOnce();
  await vi.waitFor(() => expect(ashPosts(b)).toHaveLength(1));
  await b.harness.service.handoffs.idle();

  expect(b.entered).toHaveLength(1);
  expect(b.entered[0]).toContain('Second draft.');
  expect(handoffOf(second.handoffId!)).toMatchObject({
    row: { state: 'posted', postedEntryId: ashPosts(b)[0]!.id },
    effect: { state: 'done' },
  });
  // The begun one is never run again: unknown after its one attempt, its row interrupted.
  expect(handoffOf(first.handoffId!)).toMatchObject({
    row: { state: 'interrupted', terminalReason: 'the server restarted before it could post.' },
    effect: { state: 'unknown', attempts: 1, leaseOwner: BOOT_A },
  });
  expect(handoffOf(first.handoffId!).row?.noticeState).not.toBe('none');
  expect(b.record.store.get(run.id)).toMatchObject({ status: 'settled', ending: 'completed' });

  // A later pass and a later boot carry out nothing more.
  await b.record.worker.runOnce();
  vi.setSystemTime(Date.now() + EFFECT_LEASE_MS + 1);
  const c = bootOf(BOOT_C);
  expect(await c.record.worker.runOnce()).toBe(0);
  await c.harness.service.handoffs.idle();
  expect(c.entered).toEqual([]);
  expect(ashPosts(c)).toHaveLength(1);
  expect(a.entered).toHaveLength(1);
  for (const boot of [b, c]) boot.harness.service.dispose();
});
