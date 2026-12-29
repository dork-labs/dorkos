/**
 * @vitest-environment node
 *
 * The computer records at boot (spec `space-computer-contract` §8, W5): a home
 * (a person's computer or a hub) makes its own record once, named plainly and
 * keeping this install's one-way hash; an agent computer keeps none, and its
 * doors refuse for good rather than say DorkOS is starting.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { CapabilityToolError } from '../../services/core/capabilities/capability-definition.js';
import { composeRegistry, type CapabilityDeps } from '../../services/core/capabilities/index.js';
import { INSTANCE_ID_FILENAME } from '../../lib/instance-id.js';
import { spaceComputerStore } from '../../services/space-computers/index.js';
import { spaceComputersDomain } from '../../services/space-computers/space-computer-capabilities.js';
import { PlacementSync } from '../../services/space-computers/placement-sync.js';
import { agentSync } from '../../services/core/hub-relay/agent-sync/agent-sync.js';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { eq, turnRuns } from '@dorkos/db';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { chatRunsOf, installRunComputerNames } from '../../services/runs/run-view.js';
import { remoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import {
  OWN_COMPUTER_NAME,
  computerNameOfRef,
  installHostHash,
  startSpaceComputers,
  watchPlacedAgentChanges,
} from '../space-computers.js';

/** The flow plugin's pinned provenance vector: an install id and its `dork:host:` hash. */
const INSTALL_ID = '4f7c2c6e-1b0a-4c2a-9a1e-8d3b7f6e5c21';
const INSTALL_HASH = '3c594f448c55cbfade7fd79a1915dab8';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-space-computers-boot-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the install hash', () => {
  it('is the provenance line’s own, so the two names for this computer join', () => {
    expect(installHostHash(INSTALL_ID)).toBe(INSTALL_HASH);
    expect(installHostHash(INSTALL_ID.toUpperCase())).toBe(INSTALL_HASH);
  });
});

describe('a home', () => {
  it.each(['computer', 'hub'] as const)(
    'on a %s, makes its own record once, plainly named, with the install hash',
    async (role) => {
      fs.writeFileSync(path.join(home, INSTANCE_ID_FILENAME), `${INSTALL_ID}\n`);
      const db = createTestDb();
      await startSpaceComputers({ db, dorkHome: home, role });
      const first = spaceComputerStore()!.all();
      expect(first).toEqual([
        expect.objectContaining({
          kind: 'own',
          name: OWN_COMPUTER_NAME,
          installHostHash: INSTALL_HASH,
          channelComputerId: null,
        }),
      ]);
      await startSpaceComputers({ db, dorkHome: home, role });
      expect(spaceComputerStore()!.all()).toEqual(first);
    }
  );

  it('keeps no hash, and makes no install id, when this install has none yet', async () => {
    await startSpaceComputers({ db: createTestDb(), dorkHome: home, role: 'computer' });
    expect(spaceComputerStore()!.all()[0]?.installHostHash).toBeNull();
    expect(fs.existsSync(path.join(home, INSTANCE_ID_FILENAME))).toBe(false);
  });
});

describe('an agent computer', () => {
  it('keeps no records, and its doors refuse for good, naming its home', async () => {
    await startSpaceComputers({ db: createTestDb(), dorkHome: home, role: 'agent-computer' });
    expect(spaceComputerStore()).toBeUndefined();
    const registry = composeRegistry([spaceComputersDomain], {
      logger: noopLogger,
    } as unknown as CapabilityDeps);
    for (const [id, input] of [
      ['space-computers.list', {}],
      ['space-computers.get', { hostId: '01JZZZZZZZZZZZZZZZZZZZZZZZ' }],
    ] as const) {
      const refusal = await registry.invoke(id, input).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(CapabilityToolError);
      expect((refusal as CapabilityToolError).payload).toEqual({
        code: 'SPACE_COMPUTERS_UNSUPPORTED',
        error: 'This computer keeps no computer records; its home does.',
      });
    }
  });
});

describe('an agent unregistered on the home', () => {
  it('is taken off its computer at once: its folders forgotten and no run counts as its (W11)', async () => {
    const db = createTestDb();
    await startSpaceComputers({ db, dorkHome: home, role: 'computer' });
    const hostId = spaceComputerStore()!.createLinked({
      channelComputerId: 'computer-1',
      name: 'Build box',
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
    const agentId = '01KJXYKJYW4N8QGQ5W4GB6YA01';
    const placements = new PlacementSync(db);
    placements.place(agentId, hostId);
    placements.beginSync(hostId, agentId, 1);
    placements.synced(hostId, agentId, 1, { homePath: '/c/home', deskPath: '/c/desk' });
    expect(agentSync()!.claim(hostId, { agentId }).agentId).toBe(agentId);
    let tell: (change: { kind: 'removed'; agentId: string }) => void = () => undefined;
    const known = new Set([agentId]);
    watchPlacedAgentChanges({
      onAgentsChanged: (callback) => void (tell = callback),
      get: (id) => (known.has(id) ? ({ id } as AgentManifest) : undefined),
    });
    known.delete(agentId);
    tell({ kind: 'removed', agentId });
    expect(placements.placement(agentId)?.homePath).toBeNull();
    expect(agentSync()!.claim(hostId, { agentId }).agentId).toBeNull();
  });
});

describe('the name an approval card gives a computer (DOR-5711)', () => {
  it('is the recorded name while the computer is linked, and nothing after', async () => {
    await startSpaceComputers({ db: createTestDb(), dorkHome: home, role: 'computer' });
    const store = spaceComputerStore()!;
    const { id } = store.createLinked({
      channelComputerId: 'computer-2',
      name: 'Basement build box',
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    });
    expect(computerNameOfRef(hostRefOf(id))).toBe('Basement build box');
    store.rename(id, 'Studio Mac');
    expect(computerNameOfRef(hostRefOf(id))).toBe('Studio Mac');
    store.markUnlinked(id);
    expect(computerNameOfRef(hostRefOf(id))).toBeUndefined();
    expect(computerNameOfRef(hostRefOf('01KJXYKJYW4N8QGQ5W4GB6YZ99'))).toBeUndefined();
    expect(computerNameOfRef('not a reference')).toBeUndefined();
  });

  it('names a run’s computer from startup, before any computer has reported', async () => {
    installRunComputerNames(() => undefined);
    const db = createTestDb();
    await startSpaceComputers({ db, dorkHome: home, role: 'computer' });
    const { id } = spaceComputerStore()!.createLinked({
      channelComputerId: 'computer-3',
      name: 'Attic box',
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    });
    const store = installRunRecord(db, { epoch: 'epoch-made-up', ownerHolds: () => true });
    const run = store.create({
      chatKey: 'chat-named',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    const ownerEpoch = remoteRunOwner(hostRefOf(id), '01KJXYKJYW4N8QGQ5W4GB6YB01');
    db.update(turnRuns).set({ status: 'running', ownerEpoch }).where(eq(turnRuns.id, run.id)).run();
    const shown = chatRunsOf(store, getRunRecord()!.effects, 'chat-named');
    uninstallRunRecord();
    expect(JSON.stringify(shown)).toContain('"computerName":"Attic box"');
  });

  it('is nothing on an agent computer, which keeps no records', async () => {
    await startSpaceComputers({ db: createTestDb(), dorkHome: home, role: 'agent-computer' });
    expect(computerNameOfRef(hostRefOf('01KJXYKJYW4N8QGQ5W4GB6YZ99'))).toBeUndefined();
  });
});
