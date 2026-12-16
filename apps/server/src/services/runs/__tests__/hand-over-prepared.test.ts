/** The unmounted prepared handover through the real turn port and SQLite, with a scripted runtime. */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import '../../conversations/chat-origin/__tests__/starter-rows.fixture.js'; // a new chat's birth writes its starter row, as on a Mac
import { preparedChatStarts, sessionMessageQueue } from '@dorkos/db';
import { ulid } from 'ulidx';
import { writeSessionSettings } from '../../core/runtime-seam/save-session-settings.js';
import {
  agentLaunchMaxLive,
  isAgentLaunchCapFull,
  reserveCappedLaunch,
} from '../../session/launch/launch-cap.js';
import { chatlessStartBirth } from '../../session/origin/chat-start-birth.js';
import type { PreparedHandover } from '../prepared/hand-over.js';
import {
  AGENT,
  answered,
  chats,
  computer,
  db,
  inner,
  installRecord,
  launched,
  pass,
  record,
  releases,
  settle,
  slots,
  spinOff,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow('codex');

const words = 'List the blue pieces.';

function hold(sessionId: string, runId: string) {
  const reservation = reserveCappedLaunch({ sessionId, runId });
  if (!reservation) throw new Error('Expected the fixture to own a slot');
  slots.push(reservation.cancel);
  return reservation;
}

function prepared(state: 'releasing' | 'released' = 'releasing'): PreparedHandover {
  const sessionId = randomUUID();
  const runId = ulid();
  chats.push(sessionId);
  writeSessionSettings(db, sessionId, { permissionMode: 'plan' }, chatlessStartBirth(sessionId));
  // A lower-level handover begins after the lease owner claimed and erased the plan.
  const now = Date.now();
  db.insert(preparedChatStarts)
    .values({
      sessionId,
      leaseId: randomUUID(),
      ownerAgentId: AGENT.id,
      ownerAgentPath: AGENT.home,
      boot: record.store.epoch,
      secretHash: '0'.repeat(64),
      state,
      terminalAt: state === 'released' ? now : null,
      issuedAt: now,
      admissionExpiresAt: now + 120_000,
      attemptId: runId,
      attemptedAt: now,
      retireAt: now + 86_400_000,
    })
    .run();
  return {
    boot: record.store.epoch,
    runId,
    reservation: hold(sessionId, runId),
    ownerIsCurrent: () => true,
    start: {
      sessionId,
      agentId: AGENT.id,
      cwd: AGENT.home,
      content: words,
      runtime: 'codex',
      origin: { kind: 'agent-launch' },
      tier: 'owner',
      launcher: { kind: 'agent', agentPath: AGENT.home },
      askedByRef: `dork:agent:${AGENT.id}`,
    },
  };
}

const startsOf = (runId: string) =>
  record.effects.listForRun(runId).filter((effect) => effect.kind === 'start_turn');

it('credits only the exact attempt and hands its first message over once', async () => {
  const release = prepared();
  const { sessionId } = release.start;
  const { runId } = release;
  for (let i = 1; i < agentLaunchMaxLive(); i++) hold(`other-chat-${i}`, ulid());
  expect(isAgentLaunchCapFull()).toBe(true);
  const wrongRun = ulid();
  await expect(record.handOverPrepared({ ...release, runId: wrongRun })).resolves.toEqual({
    kind: 'refused',
  });
  expect(record.store.get(wrongRun)).toBeUndefined();
  expect(launched).toEqual([]);

  const first = record.handOverPrepared(release);
  await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'already-recorded' });
  await expect(first).resolves.toEqual({ kind: 'accepted', sessionId, messageId: runId });
  await vi.waitFor(() => expect(answered).toEqual([words]));
  expect(launched).toHaveLength(1);
  expect(launched[0]).toMatchObject({ sessionId, runId, messageId: runId });
  expect(record.store.get(runId)).toMatchObject({ status: 'running', sessionId });
  expect(isAgentLaunchCapFull()).toBe(true);
  expect(startsOf(runId)).toEqual([]);
  expect(db.select().from(sessionMessageQueue).all()).toEqual([]);

  releases.shift()!();
  await settle();
  expect(isAgentLaunchCapFull()).toBe(false);
  await expect(
    record.handOverPrepared({ ...release, reservation: hold(sessionId, runId) })
  ).resolves.toEqual({ kind: 'already-recorded' });
  await pass();
  expect(answered).toEqual([words]);
});

it('refuses a moved chat while preserving the original run and releasing its hold', async () => {
  const release = prepared();
  const { start, runId, reservation } = release;
  computer.followChat = async () => ({ sessionId: 'other-chat', hops: 1 });
  await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'refused' });
  expect(record.store.get(runId)).toMatchObject({
    sessionId: start.sessionId,
    status: 'cancelled',
    endingDetail: { cancelledBecause: 'chat_moved' },
  });
  expect(reservation.heldFor({ sessionId: start.sessionId, runId })).toBe(false);
  expect(startsOf(runId)).toEqual([]);
  await pass();
  expect(launched).toEqual([]);
});

it.each(['prior boot', 'computer unavailable'] as const)(
  'releases a hold without creating a run for %s',
  async (reason) => {
    const release = prepared();
    const { runId, reservation } = release;
    const { sessionId } = release.start;
    if (reason === 'prior boot') release.boot = 'previous-fixture-boot';
    else installRecord(false);
    await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'refused' });
    expect(record.store.get(runId)).toBeUndefined();
    expect(reservation.heldFor({ sessionId, runId })).toBe(false);
    expect(launched).toEqual([]);
  }
);

it('refuses an owner that changed during the ordinary account read', async () => {
  const release = prepared();
  let current = true;
  computer.accountFacts = async () => {
    current = false;
    return { ledger: false };
  };
  const { sessionId } = release.start;
  const { runId, reservation } = release;
  await expect(
    record.handOverPrepared({ ...release, ownerIsCurrent: () => current })
  ).resolves.toEqual({ kind: 'refused' });
  expect(record.store.get(runId)?.status).toBe('cancelled');
  expect(reservation.heldFor({ sessionId, runId })).toBe(false);
  expect(startsOf(runId)).toEqual([]);
  expect(launched).toEqual([]);
});

it('refuses a late handover rather than waiting behind a live run in the released chat', async () => {
  const release = prepared('released');
  const { sessionId } = release.start;
  const { runId, reservation } = release;
  const other = 'Already counting the green pieces.';
  await expect(record.handOver(spinOff(sessionId, other))).resolves.toMatchObject({
    kind: 'handed',
  });
  await vi.waitFor(() => expect(answered).toEqual([other]));
  await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'refused' });
  expect(record.store.get(runId)).toMatchObject({
    status: 'cancelled',
    endingDetail: { cancelledBecause: 'refused_busy' },
  });
  expect(reservation.heldFor({ sessionId, runId })).toBe(false);
  releases.shift()!();
  await pass();
  expect(startsOf(runId)).toEqual([]);
  expect(answered).toEqual([other]);
});

it('refuses an ordinary account reassignment before handing over words', async () => {
  const release = prepared();
  const current = {
    id: 'fixture-account',
    label: null,
    main: false,
    room: 'out',
    usableAgainAt: null,
    liveRuns: 0,
    subscription: true,
  } as const;
  computer.accountFacts = async () => ({
    ledger: true,
    chatOpen: false,
    current,
    others: [{ ...current, id: 'other-account', room: 'ok' }],
  });
  release.start.accountHint = current.id;
  await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'refused' });
  expect(record.store.get(release.runId)).toMatchObject({
    status: 'cancelled',
    endingDetail: { cancelledBecause: 'account_not_allowed' },
  });
  expect(startsOf(release.runId)).toEqual([]);
  expect(launched).toEqual([]);
});

it('checks the owner again after the runtime lock and before giving it words', async () => {
  const release = prepared();
  const acquire = inner.acquireLock.getMockImplementation()!;
  let current = true;
  inner.acquireLock.mockImplementation((...args) => {
    current = false;
    return acquire(...args);
  });
  await expect(
    record.handOverPrepared({ ...release, ownerIsCurrent: () => current })
  ).resolves.toEqual({ kind: 'refused' });
  expect(inner.acquireLock).toHaveBeenCalledTimes(1);
  expect(inner.sendMessage).not.toHaveBeenCalled();
  expect(launched).toHaveLength(1);
  expect(startsOf(release.runId)).toEqual([]);
  expect(record.store.get(release.runId)?.status).toBe('cancelled');
});

it('leaves an unavailable reply uncertain without handing over the attempt again', async () => {
  const release = prepared();
  const { sessionId } = release.start;
  const { runId } = release;
  const handOver = computer.prepared!.handOver;
  computer.prepared!.handOver = async (request, reservation) => {
    await handOver(request, reservation);
    throw new Error('The fixture lost the reply');
  };
  await expect(record.handOverPrepared(release)).resolves.toEqual({ kind: 'uncertain' });
  await expect(
    record.handOverPrepared({ ...release, reservation: hold(sessionId, runId) })
  ).resolves.toEqual({ kind: 'already-recorded' });
  await pass();
  expect(startsOf(runId)).toEqual([]);
  expect(launched).toHaveLength(1);
  expect(answered).toEqual([words]);
});
