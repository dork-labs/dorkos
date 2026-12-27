import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import { loadLocalSpaceId, resetLocalSpaceIdForTests } from '../../lib/identity/space-id.js';
import {
  extensionComputer,
  extensionStarter,
} from '../../services/runs/__tests__/extension-start-computer.fixture.js';
import { EFFECT_LEASE_RENEW_MS } from '../../services/runs/effects/worker.js';
import {
  createRunFactsSink,
  getRunRecord,
  installRunRecord,
  recoverRuns,
  startRunEffects,
  uninstallRunRecord,
} from '../../services/runs/index.js';
import { setComputerTurnPort } from '../../services/session/turn-port/index.js';
import { holdRun, releaseRun } from '../../services/session/turn-port/facts.js';
import { holdRunStopper } from '../../services/session/turn-port/run-events.js';
import {
  installSpaceComputerStore,
  keepNoComputerRecords,
} from '../../services/space-computers/index.js';
import { localExtensionDestination, localExtensionSource } from '../computers/extension-starts.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const stores = ['shared', 'separate'] as const;

async function boot(root: string, storage: (typeof stores)[number] = 'separate') {
  const space = createDb(join(root, 'space.db'));
  const desk = storage === 'shared' ? space : createDb(join(root, 'desk.db'));
  runMigrations(space);
  if (desk !== space) runMigrations(desk);
  await loadLocalSpaceId(root);
  const computers = installSpaceComputerStore(space);
  computers.ensureOwn({ name: 'Desk', installHostHash: null });
  const extensionStarts = localExtensionSource(space)!;
  installRunRecord(space, { epoch: randomUUID(), extensionStarts });
  const record = getRunRecord()!;
  const start = extensionStarter(space, record, root, 'opencode');
  const destination = localExtensionDestination(desk)!;
  const place = destination.current()!;
  const local = extensionComputer(desk, destination.receipts, place, destination.current);
  setComputerTurnPort(local.face);
  recoverRuns();
  startRunEffects();
  return {
    record,
    start,
    source: extensionStarts(),
    destination,
    local,
    place,
    space,
    desk,
    close() {
      uninstallRunRecord();
      setComputerTurnPort(undefined);
      keepNoComputerRecords();
      resetLocalSpaceIdForTests();
      if (desk !== space) desk.$client.close();
      space.$client.close();
    },
  };
}

it.each(stores)('recovers the original Stop reply after idle restart (%s)', async (storage) => {
  const root = mkdtempSync(join(tmpdir(), 'desk-start-'));
  vi.useFakeTimers();
  let home: Awaited<ReturnType<typeof boot>> | undefined;
  let release: (() => void) | undefined;
  try {
    home = await boot(root, storage);
    expect(localExtensionSource(home.space, 'hub')).toBeUndefined();
    expect(localExtensionDestination(home.desk, 'agent-computer')).toBeUndefined();
    const { id, sessionId } = await home.start('sample');
    await vi.advanceTimersByTimeAsync(1);
    expect(home.local.dispatched).toEqual([sessionId]);
    createRunFactsSink(home.record.store).report({
      kind: 'started',
      runId: id,
      sessionId,
      openedBy: 'caller',
      runtime: 'opencode',
      runtimeTurnRef: 1,
    });
    const interrupt = vi.fn(async () => ({ runtime: 'opencode', outcome: 'acked' as const }));
    const releaseStopper = holdRunStopper(id, interrupt);
    holdRun(id);
    release = () => {
      releaseRun(id);
      releaseStopper();
    };
    const { computer, face } = home.local;
    setComputerTurnPort({
      ...face,
      extensionStart: {
        ...computer,
        stop: async (...args) => {
          await computer.stop(...args);
          setComputerTurnPort(undefined);
          throw new Error('Lost answer');
        },
      },
    });
    expect(home.record.store.get(id)?.status).toBe('started');
    await home.record.port.stop(id, 'dork:person:person-one');
    expect(home.source.get(id)?.state).toBe('retiring');
    await vi.advanceTimersByTimeAsync(1);
    expect(home.source.get(id)?.state).toBe('consumed');
    expect(home.source.stopping()).toMatchObject([{ runId: id }]);
    expect(home.destination.receipts.stopped(home.source.get(id)!)).toMatchObject({
      outcome: 'acked',
    });
    release();
    home.record.store.endTurn(home.record.store.get(id)!, 'completed');
    await vi.advanceTimersByTimeAsync(1);
    home.close();
    home = undefined;

    home = await boot(root, storage);
    setComputerTurnPort(undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(home.record.effects.nextWorkAt(home.record.store.epoch)).toBeUndefined();
    expect(home.source.stopping()).toMatchObject([{ runId: id }]);
    const wrong = { ...home.place, computerId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' };
    const wrongStop = vi.fn(home.local.computer.stop);
    setComputerTurnPort({
      ...home.local.face,
      extensionStart: {
        ...home.local.computer,
        current: () => wrong,
        stop: wrongStop,
      },
    });
    await vi.advanceTimersByTimeAsync(EFFECT_LEASE_RENEW_MS);
    expect(wrongStop).not.toHaveBeenCalled();
    expect(home.source.stopping()).toHaveLength(1);
    setComputerTurnPort(home.local.face);
    await vi.advanceTimersByTimeAsync(EFFECT_LEASE_RENEW_MS);
    expect(home.source.stopping()).toEqual([]);
    expect(home.record.store.get(id)?.endingDetail.stopRequests).toMatchObject([
      { by: 'dork:person:person-one', outcome: 'acked' },
    ]);
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(home.local.dispatched).toEqual([]);
  } finally {
    release?.();
    home?.close();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

it('bounds outstanding decisions across idle ticks and resumes the next start behind a slow reply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-start-'));
  vi.useFakeTimers();
  const releases: Array<() => void> = [];
  const seen: string[] = [];
  let home: Awaited<ReturnType<typeof boot>> | undefined;
  try {
    home = await boot(root);
    const { computer, face } = home.local;
    setComputerTurnPort({
      ...face,
      extensionStart: {
        ...computer,
        retire: async (start) => {
          seen.push(start.runId);
          if (releases.length < 2) await new Promise<void>((resolve) => releases.push(resolve));
          return computer.retire(start);
        },
      },
    });
    const ids: string[] = [];
    for (const name of ['one', 'two', 'three']) {
      const { id } = await home.start(name);
      ids.push(id);
      home.source.offer(home.source.get(id)!);
      await home.record.port.stop(id);
    }
    ids.sort();
    await vi.advanceTimersByTimeAsync(2 * EFFECT_LEASE_RENEW_MS);
    expect(seen).toEqual(ids.slice(0, 2));
    releases[1]!();
    await vi.advanceTimersByTimeAsync(EFFECT_LEASE_RENEW_MS);
    expect(seen).toEqual(ids);
    expect(home.source.retiring().map(({ runId }) => runId)).toEqual([ids[0]]);
    releases[0]!();
    await vi.advanceTimersByTimeAsync(1);
    expect(home.source.retiring()).toEqual([]);
    expect(home.local.dispatched).toEqual([]);
  } finally {
    for (const release of releases) release();
    await vi.advanceTimersByTimeAsync(1);
    home?.close();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});
