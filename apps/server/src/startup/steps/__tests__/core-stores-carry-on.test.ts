/**
 * The real core-stores startup step wires the bound a turn recovery continues
 * after a restart carries (`recovery.ceilingOf`): no stronger than the chat's
 * latest turn, a teammate's limit included. A boot that wired only the chat's
 * hold would continue a teammate's chain at the owner's full level, while the
 * recovery tests, which wire their own bound, stayed green.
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
import type { ServerRefs } from '../../server-refs.js';
import { wireCoreStores } from '../core-stores.js';

const CHAT = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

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

it('continues a turn a restart cut inside the teammate’s limit its chain ran under', async () => {
  // Purpose (Security): fails if recovery continues a teammate's chain at the owner's full level.
  await ranUnder(CHAT, TEAMMATE_LIMIT);
  const record = getRunRecord()!;
  // A turn whose start was never saved: the continuation's bound is the boot's to give.
  const dead = record.store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'interactive' },
  });
  record.effects.insert(continueAfterRestartEffect(dead, Date.now()));
  await record.worker.runOnce();
  const [continuation] = record.store
    .listForChat(CHAT)
    .filter((run) => run.continuesRunId === dead.id);
  const start = record.effects.byKey(`start:${continuation!.id}:${continuation!.attempt}`);
  expect(start?.payload).toMatchObject({ permissionCeiling: TEAMMATE_LIMIT });
});
