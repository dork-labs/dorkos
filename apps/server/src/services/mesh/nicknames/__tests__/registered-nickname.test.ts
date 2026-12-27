/**
 * Every read of an agent's manifest serves the nickname the registry holds, over a
 * real registry, real files and Block Buddies' own names (DOR-3065).
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MeshCore } from '@dorkos/mesh';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import { writeManifest } from '@dorkos/shared/manifest';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { createAgentsRoutes } from '../../../../routes/agents.js';
import { agentDoorDeps } from '../../../../startup/steps/agent-persona-deps.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { createAgentWorkspace } from '../../../core/agent-creator.js';
import { getCoreTools } from '../../../core/operator/agent-tools/core-tools.js';
import { updateAgentManifest } from '../../../core/operator/agent-updater.js';
import type { MarketplaceInstaller } from '../../../marketplace/installer/marketplace-installer.js';
import { disclosedEffectsOf } from '../../../marketplace/preview/disclosed-effects.js';
import { createCoreToolReach } from '../../../../startup/agent-tool-reach/core-tool-reach.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { blockBuddyNamer } from '../block-buddy-namer.js';

/** Bound once for the file; the app behind it is this case's. */
const target = swappableServer();
let base: string;

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'registered-nickname-')));
  await initBoundary(base);
  initConfigManager(path.join(base, 'dork-home'));
});

afterEach(async () => {
  clearTestHomes();
  await fs.rm(base, { recursive: true, force: true });
});

it("serves the registry's nickname", async () => {
  const db = createTestDb();
  const mesh = new MeshCore({
    db,
    defaultScanRoot: base,
    nicknames: { namer: blockBuddyNamer, enabled: () => false },
  });
  const write = async (folder: string, id: string) => {
    const home = path.join(base, folder);
    await fs.mkdir(home, { recursive: true });
    const manifest = AgentManifestSchema.parse({
      id,
      name: folder,
      runtime: 'claude-code',
      registeredAt: '2026-01-01T00:00:00.000Z',
      registeredBy: 'test',
      nickname: 'Calm Otter',
    });
    await writeManifest(home, manifest);
    return home;
  };
  // Reached through a link, so its registered path is not its real one.
  await write('real', '01JKABC0000100000000000000');
  const first = path.join(base, 'first');
  await fs.symlink(path.join(base, 'real'), first);
  const second = await write('second', '01JKABC0000200000000000000');
  const third = await write('third', '01JKABC0000300000000000000');
  const packaged = path.join(base, 'dork-home', 'agents', 'packaged');
  await mesh.syncFromDisk(first);
  await mesh.syncFromDisk(second);
  registerTestHomes([first, second, third]);

  const install = async () => {
    await write('dork-home/agents/packaged', '01JKABC0000400000000000000');
    await mesh.syncFromDisk(packaged);
    return { installPath: packaged };
  };
  const installer = { install } as unknown as MarketplaceInstaller;
  target.mount(
    honoGroupListener({
      path: '/api/agents',
      routes: createAgentsRoutes({
        meshCore: mesh,
        marketplace: () => ({ installer, dorkHome: path.join(base, 'dork-home') }),
      }),
    })
  );
  const deps = { meshCore: mesh, defaultCwd: base, coreReach: createCoreToolReach() };
  const getAgent = getCoreTools(deps as unknown as AgentToolDeps).find(
    ({ name }) => name === 'get_agent'
  )!;
  const { agentHomeDeps } = agentDoorDeps(db, () => mesh);
  const served = async (home: string) => {
    const lookup = await request(target.server)
      .post('/api/agents/lookups')
      .send({ paths: [home] });
    const asked = await getAgent.handler({ cwd: home } as never);
    const body = { description: 'changed' };
    const agents = [
      lookup.body.agents[home],
      (await agentHomeDeps.agentAt(home))?.manifest,
      (asked.structuredContent as { agent: unknown }).agent,
      await updateAgentManifest({ agentPath: home, body, meshCore: mesh }),
    ] as { id: string; nickname?: string }[];
    expect(new Set(agents.map(({ id }) => id)).size).toBe(1);
    return agents.map(({ nickname }) => nickname);
  };
  expect(await served(first)).toEqual(Array(4).fill('Calm Otter'));
  expect(await served(second)).toEqual(Array(4).fill(undefined));

  const adopted = await createAgentWorkspace(
    { name: 'third', directory: third, skipTemplateDownload: true },
    mesh,
    { marketplace: true }
  );
  expect(adopted.manifest).toMatchObject({ id: '01JKABC0000300000000000000' });
  expect(adopted.manifest.nickname).toBeUndefined();

  const approvedDisclosure = disclosedEffectsOf({
    hooks: [],
    schedules: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
  });
  const created = await request(target.server)
    .post('/api/agents')
    .send({
      name: 'packaged',
      package: { name: 'packaged', approvedDisclosure, approvedContentHash: 'x' },
    });
  expect(created.body).toMatchObject({ id: '01JKABC0000400000000000000' });
  expect(created.body.nickname).toBeUndefined();
});
