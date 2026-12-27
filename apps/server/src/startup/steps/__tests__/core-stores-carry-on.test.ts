/**
 * The real core-stores startup step wires the bound a turn recovery continues
 * after a restart carries (`recovery.ceilingOf`): no stronger than the chat's
 * latest turn, a teammate's limit included.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { getRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { continueAfterRestartEffect } from '../../../services/runs/recovery/continue-after-restart.js';
import {
  TEAMMATE_LIMIT,
  ranUnder,
} from '../../../services/core/turn-power/__tests__/teammate-turn.fixture.js';
import { markRunningTurnOutsider } from '../../../services/core/turn-power/turn-levels.js';
import type { StartPayload } from '../../../services/runs/effects/start-payload.js';
import type { ServerRefs } from '../../server-refs.js';
import { wireCoreStores } from '../core-stores.js';

const CHAT = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const STRANGER_CHAT = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e50';
const READ_CHAT = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e51';

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'core-stores-carry-on-')));
  vi.stubEnv('HOME', path.join(root, 'home'));
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  initConfigManager(path.join(root, 'dork'));
  await wireCoreStores({} as ServerRefs, { dorkHome: path.join(root, 'dork'), db: createTestDb() });
});

afterAll(async () => {
  uninstallRunRecord();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** The saved start of the turn recovery makes for one a restart cut, whose own start is `saved`. */
async function continuedStart(chat: string, saved?: StartPayload): Promise<unknown> {
  const record = getRunRecord()!;
  const dead = record.store.create({
    chatKey: chat,
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'interactive' },
  });
  if (saved) {
    record.effects.insert({
      kind: 'start_turn',
      key: `start:${dead.id}:${dead.attempt}`,
      runId: dead.id,
      payload: saved,
      delivery: 'once',
      notAfter: Date.now(),
    });
  }
  record.effects.insert(continueAfterRestartEffect(dead, Date.now()));
  await record.worker.runOnce();
  const [continuation] = record.store
    .listForChat(chat)
    .filter((run) => run.continuesRunId === dead.id);
  return record.effects.byKey(`start:${continuation!.id}:${continuation!.attempt}`)?.payload;
}

it('continues a turn a restart cut inside the teammate’s limit its chain ran under', async () => {
  // Purpose: the continuation stays inside the teammate's limit.
  await ranUnder(CHAT, TEAMMATE_LIMIT);
  expect(await continuedStart(CHAT)).toMatchObject({ permissionCeiling: TEAMMATE_LIMIT });
});

it('continues a stranger’s turn held and marked, and names the hold as a continuation’s', async () => {
  // Purpose: the continuation keeps the hold, its name and the mark.
  await ranUnder(STRANGER_CHAT, 'runtime-default');
  expect(await continuedStart(STRANGER_CHAT)).toMatchObject({
    permissionCeiling: 'runtime-default',
    continuationHold: true,
    carriedMarks: { outsider: true },
  });
});

it('continues a turn that read outside words marked, with no limit it did not have', async () => {
  await ranUnder(READ_CHAT);
  markRunningTurnOutsider(READ_CHAT);
  const start = await continuedStart(READ_CHAT);
  expect(start).toMatchObject({ carriedMarks: { outsider: true }, continues: true });
  expect(start).not.toHaveProperty('permissionCeiling');
});

it('continues a turn at its own saved limit, marked, and reads the chat’s bound again', async () => {
  await ranUnder(STRANGER_CHAT, 'runtime-default');
  const own = { asks: 'when-risky', reach: 'edit' } as const;
  expect(await continuedStart(STRANGER_CHAT, { tier: 'owner', permissionCeiling: own })).toEqual(
    expect.objectContaining({
      permissionCeiling: own,
      carriedMarks: { outsider: true },
      continues: true,
    })
  );
});
