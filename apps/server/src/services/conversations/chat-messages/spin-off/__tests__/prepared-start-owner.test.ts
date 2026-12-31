/** The private lease over the migrated SQLite database and the ordinary scripted launch. */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import '../../../chat-origin/__tests__/starter-rows.fixture.js'; // a new chat's birth writes its starter row, as on a Mac
import {
  agents,
  eq,
  preparedChatStarts,
  sessionBirthAllocations,
  sessionMetadata,
  turnRuns,
} from '@dorkos/db';
import { preparedComputer } from '../../../../../startup/agent-tool-reach/session-start.js';
import { writeSessionSettings } from '../../../../core/runtime-seam/save-session-settings.js';
import {
  AGENT,
  answered,
  chats,
  computer,
  db,
  launched,
  pass,
  record,
  useHandOverNow,
} from '../../../../runs/__tests__/hand-over-now.fixture.js';
import {
  agentLaunchMaxLive,
  isAgentLaunchCapFull,
  reserveCappedLaunch,
} from '../../../../session/launch/launch-cap.js';
import {
  PreparedStartOwner,
  type ApprovedPreparedStart,
  type PreparedStartKey,
  type PreparedStartOwnerOptions,
} from '../prepared-start-owner.js';

useHandOverNow('codex');

const owners: PreparedStartOwner[] = [];
afterEach(async () => {
  for (const start of owners.splice(0)) await start.close();
});

const DAY = 24 * 60 * 60_000;
const issued = 1_790_000_000_000;
const owner = () => ({ id: AGENT.id, path: AGENT.home });
const prompt = 'Sort some blue pieces.';
const approval = (): ApprovedPreparedStart => ({
  start: {
    cwd: AGENT.home,
    content: prompt,
    runtime: 'codex',
    origin: { kind: 'agent-launch' },
    tier: 'owner',
    askedByRef: `dork:agent:${AGENT.id}`,
  },
  settings: { permissionMode: 'plan' },
  review: { mode: 'plan', byPerson: false, options: { cwd: AGENT.home } },
});

function service(options: Partial<PreparedStartOwnerOptions> = {}) {
  let now = issued;
  const start = new PreparedStartOwner(db, {
    computer: preparedComputer,
    boot: record.store.epoch,
    hasRunForKey: record.store.hasRunForKey,
    ownerIsCurrent: (a) =>
      db.select().from(agents).where(eq(agents.id, a.id)).get()?.projectPath === a.path,
    hasLiveSession: () => false,
    revalidate: async () => ({ mode: 'plan' }),
    writeSettings: writeSessionSettings,
    handOver: record.handOverPrepared,
    readRun: (id) => record.store.get(id),
    now: () => now,
    ...options,
  });
  owners.push(start);
  start.startMaintenance();
  return { start, at: (time: number) => (now = time) };
}

function prepare(start: PreparedStartOwner): PreparedStartKey {
  const key = start.prepare(owner(), approval());
  if (!key) throw new Error('Expected a prepared chat');
  chats.push(key.sessionId);
  return key;
}

function lease(key: PreparedStartKey) {
  const row = db
    .select()
    .from(preparedChatStarts)
    .where(eq(preparedChatStarts.sessionId, key.sessionId))
    .get();
  if (!row) throw new Error('Expected the fixture receipt');
  return row;
}

const settings = (id: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

function barrier() {
  let signal!: () => void;
  const reached = new Promise<void>((resolve) => (signal = resolve));
  return { reached, signal };
}

it('rolls back settings and capacity when the birth writer fails', () => {
  const holds = Array.from({ length: agentLaunchMaxLive() - 1 }, (_, i) =>
    reserveCappedLaunch({ sessionId: `other-chat-${i}` })
  );
  try {
    const { start } = service({
      writeSettings: (...args) => {
        writeSessionSettings(...args);
        throw new Error('Fixture birth failed before commit');
      },
    });
    expect(() => start.prepare(owner(), approval())).toThrow('Fixture birth failed before commit');
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
    expect(db.select().from(preparedChatStarts).all()).toEqual([]);
    expect(db.select().from(sessionBirthAllocations).all()).toEqual([]);
    expect(isAgentLaunchCapFull()).toBe(false);
  } finally {
    for (const hold of holds) hold?.cancel();
  }
});

it('does not return a key or hold before an outer transaction can roll back', () => {
  const { start } = service();
  expect(() => db.transaction(() => start.prepare(owner(), approval()))).toThrow(
    'Prepared chat must own its birth transaction'
  );
  expect(db.select().from(preparedChatStarts).all()).toEqual([]);
  expect(db.select().from(sessionMetadata).all()).toEqual([]);
  const holds = Array.from({ length: agentLaunchMaxLive() }, (_, i) =>
    reserveCappedLaunch({ sessionId: `other-chat-${i}` })
  );
  try {
    expect(holds.every(Boolean)).toBe(true);
  } finally {
    for (const hold of holds) hold?.cancel();
  }
});

it('skips a chat with a stored run and preserves its settings if a run appears before release', async () => {
  const occupied = randomUUID();
  const fresh = randomUUID();
  const ids = [occupied, fresh];
  const { start } = service({ mintSessionId: () => ids.shift()! });
  const queue = (chatKey: string) =>
    record.store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  queue(occupied);
  const key = prepare(start);
  expect(key.sessionId).toBe(fresh);
  expect(settings(occupied)).toBeUndefined();

  const saved = settings(fresh);
  const other = queue(fresh);
  await expect(start.release(owner(), key)).resolves.toMatchObject({ state: 'refused' });
  expect(settings(fresh)).toEqual(saved);
  expect(record.store.get(other.id)).toEqual(other);
  expect(lease(key).attemptId).toBeNull();
  expect(launched).toEqual([]);
});

it('preserves an occupied chat and requires the exact owner, chat, lease and secret', async () => {
  const occupied = randomUUID();
  const fresh = randomUUID();
  writeSessionSettings(db, occupied, { model: 'existing-fixture-model' });
  const ids = [occupied, fresh];
  const { start } = service({ mintSessionId: () => ids.shift()! });
  const key = prepare(start);
  expect(key.sessionId).toBe(fresh);
  expect(settings(occupied)?.model).toBe('existing-fixture-model');
  expect(settings(fresh)).toMatchObject({ runtime: null, modelLaunchState: 'pending-v1' });
  expect(lease(key).secretHash).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(lease(key)).includes(key.leaseSecret)).toBe(false);
  for (const changed of [
    { sessionId: occupied },
    { leaseId: randomUUID() },
    { leaseSecret: randomBytes(32).toString('base64url') },
  ]) {
    await expect(start.release(owner(), { ...key, ...changed })).resolves.toEqual({
      state: 'missing',
    });
  }
  expect(start.status({ ...owner(), path: '/fixture/other-agent' }, key)).toEqual({
    state: 'missing',
  });
  expect(start.cancel(owner(), key)).toMatchObject({ state: 'canceled' });
  expect(settings(fresh)).toBeUndefined();
  expect(lease(key)).toMatchObject({ state: 'canceled', plan: null, planHash: null });
  expect(launched).toEqual([]);
});

it('erases the plan at the claim and recovers one exact acceptance after a lost reply', async () => {
  const entered = barrier();
  const ready = barrier();
  const hold = vi.fn(async (input: Parameters<typeof record.handOverPrepared>[0]) => {
    entered.signal();
    await ready.reached;
    return record.handOverPrepared(input);
  });
  const { start } = service({ handOver: hold });
  const key = prepare(start);
  const release = start.release(owner(), key);
  await entered.reached;
  try {
    const { attemptId } = lease(key);
    expect(attemptId).toBeTruthy();
    expect(lease(key)).toMatchObject({
      state: 'releasing',
      plan: null,
      planHash: null,
      attemptedAt: issued,
    });
    await expect(start.release(owner(), key)).resolves.toMatchObject({ state: 'releasing' });
    expect(start.cancel(owner(), key)).toMatchObject({ state: 'releasing' });
    expect(hold).toHaveBeenCalledTimes(1);
  } finally {
    ready.signal();
  }
  await expect(release).resolves.toMatchObject({ state: 'released' });
  await vi.waitFor(() => expect(answered).toEqual([prompt]));
  const recovered = service({ boot: 'new-fixture-boot', handOver: hold });
  recovered.at(issued + 121_000);
  await expect(recovered.start.release(owner(), key)).resolves.toMatchObject({
    state: 'released',
    sessionId: key.sessionId,
    acceptedMessageId: lease(key).attemptId,
  });
  expect(hold).toHaveBeenCalledTimes(1);
  expect(launched).toHaveLength(1);
  recovered.at(issued + DAY);
  expect(recovered.start.status(owner(), key)).toEqual({ state: 'missing' });
  expect(settings(key.sessionId)?.runtime).toBe('codex');
});

it('gives two concurrently revalidated releases one original attempt', async () => {
  const ready = barrier();
  const revalidate = vi.fn(async () => {
    await ready.reached;
    return { mode: 'plan' };
  });
  const handOver = vi.fn((input: Parameters<typeof record.handOverPrepared>[0]) =>
    record.handOverPrepared(input)
  );
  const { start } = service({ revalidate, handOver });
  const key = prepare(start);
  const first = start.release(owner(), key);
  const second = start.release(owner(), key);
  try {
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect(lease(key).attemptId).toBeNull();
  } finally {
    ready.signal();
  }
  const receipts = await Promise.all([first, second]);
  expect(receipts.map(({ state }) => state).sort()).toEqual(['released', 'releasing']);
  expect(handOver).toHaveBeenCalledTimes(1);
  expect(
    db
      .select()
      .from(turnRuns)
      .all()
      .map(({ id }) => id)
  ).toEqual([lease(key).attemptId]);
  expect(launched).toHaveLength(1);
});

it('revokes held plans on shutdown and lets the exact releasing handover finish', async () => {
  const entered = barrier();
  const ready = barrier();
  const { start } = service({
    handOver: async (input) => {
      entered.signal();
      await ready.reached;
      return record.handOverPrepared(input);
    },
  });
  const waiting = prepare(start);
  const active = prepare(start);
  const released = start.release(owner(), active);
  await entered.reached;
  const drained = Promise.resolve(start.close());
  let closed = false;
  void drained.then(() => (closed = true));
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    expect(start.prepare(owner(), approval())).toBeNull();
    expect(start.status(owner(), waiting)).toMatchObject({ state: 'canceled' });
    expect(settings(waiting.sessionId)).toBeUndefined();
    expect(start.status(owner(), active)).toMatchObject({ state: 'releasing' });
  } finally {
    ready.signal();
    await released;
  }
  await drained;
  expect(lease(active).state).toBe('released');
  await expect(released).resolves.toMatchObject({ state: 'released' });
  expect(launched).toHaveLength(1);
});

it('keeps the original hold and recovers only its exact delivered run after restart', async () => {
  const ready = barrier();
  let original: ReturnType<typeof record.handOverPrepared> | undefined;
  computer.accountFacts = async () => {
    await ready.reached;
    return { ledger: false };
  };
  const { start } = service({
    handOver: (input) => {
      original = record.handOverPrepared(input);
      return record.handOverPrepared(input);
    },
  });
  const key = prepare(start);
  try {
    await expect(start.release(owner(), key)).resolves.toMatchObject({ state: 'releasing' });
    await expect(start.release(owner(), key)).resolves.toMatchObject({ state: 'releasing' });
    expect(launched).toEqual([]);
  } finally {
    ready.signal();
  }
  await expect(original).resolves.toMatchObject({ kind: 'accepted', sessionId: key.sessionId });
  await pass();
  expect(answered).toEqual([prompt]);
  expect(launched).toHaveLength(1);
  const attemptId = lease(key).attemptId!;
  const run = record.store.get(attemptId)!;
  expect(run.deliveredAt).toBeTruthy();
  // A wrong chat and a merely started turn cannot prove the original delivery.
  const readRun = vi.fn(() => ({ ...run, sessionId: 'another-chat' }));
  const recovered = service({ boot: 'new-fixture-boot', readRun });
  recovered.at(issued + 121_000);
  expect(recovered.start.status(owner(), key)).toMatchObject({ state: 'uncertain' });
  readRun.mockReturnValue({ ...run, deliveredAt: null });
  await expect(recovered.start.release(owner(), key)).resolves.toMatchObject({
    state: 'uncertain',
  });
  readRun.mockImplementation(() => record.store.get(attemptId)!);
  await expect(recovered.start.release(owner(), key)).resolves.toMatchObject({
    state: 'released',
    sessionId: key.sessionId,
    acceptedMessageId: attemptId,
  });
  expect(lease(key)).toMatchObject({ plan: null, retireAt: issued + DAY });
  expect(launched).toHaveLength(1);
});

it('keeps a crash between claim and dispatch uncertain without replaying the erased plan', async () => {
  const entered = barrier();
  const interrupted = barrier();
  const { start } = service({
    handOver: async () => {
      entered.signal();
      await interrupted.reached;
      throw new Error('Fixture ended before dispatch');
    },
  });
  const key = prepare(start);
  const release = start.release(owner(), key);
  await entered.reached;
  try {
    expect(lease(key)).toMatchObject({ state: 'releasing', plan: null });
    const recovered = service({ boot: 'new-fixture-boot' });
    await expect(recovered.start.release(owner(), key)).resolves.toMatchObject({
      state: 'uncertain',
    });
    expect(record.store.get(lease(key).attemptId!)).toBeUndefined();
    expect(launched).toEqual([]);
    recovered.at(issued + DAY);
    expect(recovered.start.status(owner(), key)).toEqual({ state: 'missing' });
    expect(settings(key.sessionId)).toBeDefined();
  } finally {
    interrupted.signal();
    await release;
  }
});

it('cancels a disconnected release before claim and never replays it', async () => {
  const controller = new AbortController();
  const { start } = service({
    revalidate: async () => {
      controller.abort();
      return { mode: 'plan' };
    },
  });
  const key = prepare(start);
  await expect(start.release(owner(), key, controller.signal)).resolves.toMatchObject({
    state: 'canceled',
  });
  expect(lease(key)).toMatchObject({ plan: null, attemptId: null });
  expect(settings(key.sessionId)).toBeUndefined();
  await expect(start.release(owner(), key)).resolves.toMatchObject({ state: 'canceled' });
  expect(launched).toHaveLength(0);
});

it('does not hand over after revalidation refuses or the first settings have changed', async () => {
  const refusal = service({ revalidate: async () => null });
  const refused = prepare(refusal.start);
  await expect(refusal.start.release(owner(), refused)).resolves.toMatchObject({
    state: 'refused',
  });
  expect(settings(refused.sessionId)).toBeUndefined();

  const { start } = service();
  const changed = prepare(start);
  // Even an old persisted row that diverged must survive rollback.
  db.update(sessionMetadata)
    .set({ model: 'kept-model' })
    .where(eq(sessionMetadata.sessionId, changed.sessionId))
    .run();
  await expect(start.release(owner(), changed)).resolves.toMatchObject({ state: 'refused' });
  expect(settings(changed.sessionId)?.model).toBe('kept-model');
  expect(lease(changed).attemptId).toBeNull();
  expect(db.select().from(turnRuns).all()).toEqual([]);
  expect(launched).toEqual([]);
});

it('expires an unattempted old boot and retires at the original admission cutoff plus a day', async () => {
  const { start } = service();
  const key = prepare(start);
  const later = service({ boot: 'new-fixture-boot' });
  const deadline = issued + 120_000;
  later.at(issued + 1);
  expect(lease(key).state).toBe('expired');
  await expect(later.start.release(owner(), key)).resolves.toMatchObject({ state: 'expired' });
  expect(lease(key)).toMatchObject({ retireAt: deadline + DAY, plan: null, attemptId: null });
  expect(settings(key.sessionId)).toBeUndefined();
  later.at(deadline + DAY - 1);
  expect(later.start.status(owner(), key)).toMatchObject({ state: 'expired' });
  later.at(deadline + DAY);
  expect(later.start.status(owner(), key)).toEqual({ state: 'missing' });
  expect(launched).toEqual([]);
});

it('expires abandoned starts and retires receipts without a read, leaving a bound chat intact', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const holds = Array.from({ length: agentLaunchMaxLive() - 2 }, (_, i) =>
    reserveCappedLaunch({ sessionId: `other-chat-${i}` })
  );
  try {
    const { start, at } = service();
    start.startMaintenance();
    expect(vi.getTimerCount()).toBe(1);
    const abandoned = prepare(start);
    const bound = prepare(start);
    db.update(sessionMetadata)
      .set({ runtime: 'codex' })
      .where(eq(sessionMetadata.sessionId, bound.sessionId))
      .run();
    const retained = settings(bound.sessionId);
    expect(retained?.runtime).toBe('codex');
    expect(isAgentLaunchCapFull()).toBe(true);
    const deadline = issued + 120_000;
    at(deadline + 1);
    vi.advanceTimersByTime(60_000);
    expect(isAgentLaunchCapFull()).toBe(false);
    expect(settings(abandoned.sessionId)).toBeUndefined();
    for (const key of [abandoned, bound]) {
      expect(lease(key)).toMatchObject({
        state: 'expired',
        plan: null,
        planHash: null,
        settingsHash: null,
        retireAt: deadline + DAY,
      });
    }
    at(deadline + DAY - 1);
    vi.advanceTimersByTime(60_000);
    expect(db.select().from(preparedChatStarts).all()).toHaveLength(2);
    at(deadline + DAY);
    vi.advanceTimersByTime(60_000);
    expect(db.select().from(preparedChatStarts).all()).toHaveLength(0);
    expect(settings(bound.sessionId)).toEqual(retained);
    expect(launched).toEqual([]);
    start.close();
    start.startMaintenance();
    expect(vi.getTimerCount()).toBe(0);
    expect(start.canPrepare(owner())).toBe(false);
  } finally {
    for (const hold of holds) hold?.cancel();
    vi.useRealTimers();
  }
});
