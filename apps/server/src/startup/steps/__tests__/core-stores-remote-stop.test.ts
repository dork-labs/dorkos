/**
 * The real core-stores startup step supplies the run record's way to other
 * computers (`RemoteQueueSources.stopRun`, spec `space-computer-contract`
 * §5.2, W16): the port's stop and a pause of a run another computer owns both
 * reach that computer's own controls. A boot that supplied none would answer
 * `unconfirmed` without asking, while the stop tests, which supply their own,
 * stayed green. The computer is away here, so both read `unconfirmed`; what
 * tells the two apart is the audit row its controls write for each stop.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { getRunRecord, pauseOnComputer, uninstallRunRecord } from '../../../services/runs/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  getComputerTurnPort,
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../../services/session/turn-port/index.js';
import { spaceComputerStore } from '../../../services/space-computers/index.js';
import type { ServerRefs } from '../../server-refs.js';
import { wireCoreStores } from '../core-stores.js';

const AGENT = '01SCOUTAGENTULID0000000000';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

let root: string;
let db: Db;
let macBefore: ComputerTurnPort | undefined;

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'core-stores-remote-stop-')));
  vi.stubEnv('HOME', path.join(root, 'home'));
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  initConfigManager(path.join(root, 'dork'));
  db = createTestDb();
  await wireCoreStores({} as ServerRefs, { dorkHome: path.join(root, 'dork'), db });
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  macBefore = getComputerTurnPort();
});

afterAll(async () => {
  setComputerTurnPort(macBefore);
  uninstallRunRecord();
  resetAuditTrail();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('stops another computer’s run through that computer, for the port’s stop and a pause', async () => {
  const askedHere: string[] = [];
  setComputerTurnPort({
    stop: async (runId: string) => {
      askedHere.push(runId);
      return { outcome: 'closed', runtime: 'claude-code' };
    },
    pause: async (_pause: unknown, runIds: readonly string[]) => {
      askedHere.push(...runIds);
      return { runs: [] };
    },
  } as unknown as ComputerTurnPort);
  const computer = spaceComputerStore()!.createLinked({
    channelComputerId: 'build-box',
    name: 'Build box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  });
  const host = hostRefOf(computer.id);
  const { store, port } = getRunRecord()!;
  const queued = store.create({
    chatKey: 'chat-away',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
    agentId: AGENT,
  });
  const starting = store.move(queued, 'starting', {
    ownerEpoch: remoteRunOwner(host, BOOT),
    leaseUntil: null,
  });
  const run = store.move(starting, 'started', { startedAt: store.stamp() });
  /** Each stop the computer's own controls recorded, as the computer and the run it names. */
  const stops = () =>
    db.$client
      .prepare(
        "select container_id, target_id from audit_events where action = 'hub.relay.turn.stop'"
      )
      .all();
  const throughIt = { container_id: host, target_id: run.id };

  await expect(port.stop(run.id)).resolves.toMatchObject({ outcome: 'unconfirmed' });
  expect(stops()).toEqual([throughIt]);

  await pauseOnComputer({
    agentId: AGENT,
    name: 'Scout',
    pausedAt: '2026-12-01T09:00:00.000Z',
    home: '/projects/scout',
    by: 'dork:person:install:made-up',
  });
  expect(stops()).toEqual([throughIt, throughIt]);
  expect(askedHere).toEqual([]);
});
