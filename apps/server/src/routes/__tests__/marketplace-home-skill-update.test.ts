import { mkdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AgentHomeSchema } from '@dorkos/shared/agent-facts';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import {
  bodyPath,
  confirmedHomeSkillFixture,
  reference,
} from '../../services/marketplace/__tests__/confirmed-home-skill-fixture.js';
import { ensureSnapshot } from '../../services/extensions/pin/extension-snapshots.js';
import { scanUpdateView } from '../../services/marketplace/flows/update-installed.js';
import { UpdateFlow } from '../../services/marketplace/flows/update.js';
import * as reader from '../../services/marketplace/lib/installed-home-skill-reader.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import { marketplaceDomain } from '../../services/marketplace-mcp/marketplace-capabilities.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createMarketplaceRoutes } from '../marketplace.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

let f: Awaited<ReturnType<typeof confirmedHomeSkillFixture>>;
let updater: UpdateFlow;
const approvalDb = createTestDb();
const approvals = new ApprovalService(approvalDb);
const registry = composeRegistry([marketplaceDomain], {
  logger: noopLogger,
  marketplaceDeps: {} as MarketplaceMcpDeps,
});

beforeAll(async () => {
  f = await confirmedHomeSkillFixture();
  updater = new UpdateFlow(f);
  initCapabilityTierGate({ approvals });
});
afterAll(async () => {
  resetCapabilityTierGate();
  approvalDb.$client.close();
  if (f) await rm(f.root, { recursive: true, force: true });
});

const owner = frontDoorStepUpHarness(() => [
  {
    path: '/api/marketplace',
    routes: createMarketplaceRoutes({
      ...f,
      updateFlow: updater,
      capabilityRegistry: () => registry,
      consent: { settle: async () => {}, removed: () => {} },
      confirmationProvider: {
        requestInstallConfirmation: async () => {
          throw new Error('Unexpected agent card');
        },
        resolveToken: async () => {
          throw new Error('Unexpected agent token');
        },
      },
      onPluginsChanged: () => {},
      heldBackCards: { approvals, onGranted: async () => {} },
    }),
  },
]);

it('issues a fresh Home skill selector after the owner confirms the exact project plugin update', async () => {
  const projectPath = f.req.projectPath;
  const installed = await f.installer.install(f.req, await f.approval());
  const projection = path.join(projectPath, '.agents', 'skills');
  await mkdir(projection, { recursive: true });
  await symlink(
    path.dirname(path.join(installed.installPath, bodyPath)),
    path.join(projection, 'valid-plugin__check'),
    'junction'
  );
  const scope = {
    agentId: 'fixture-agent',
    sessionId: 'fixture-chat',
    home: AgentHomeSchema.parse(projectPath),
    isCurrent: () => true,
  };
  const deps = {
    dorkHome: f.dorkHome,
    canRead: () => true,
    snapshot: (slot: string, digest: string) => ensureSnapshot(f.dorkHome, slot, digest),
  };
  const selectorForResource = async () =>
    (await reader.listInstalledHomeSkills(deps, scope))[0]?.assets.find(
      (entry) => entry.reference === reference
    )?.id;

  const original = await selectorForResource();
  expect(original).toBeDefined();
  expect(await reader.readInstalledHomeSkillText(deps, scope, original!)).toBe('Publisher fixture');
  const planUpdate = async () =>
    updater.planInstallations({
      installations: await scanUpdateView(f, projectPath),
      disclose: true,
    });
  await f.replaceSource();
  const plan = await planUpdate();
  const [next] = plan.checks;
  expect(next?.status, next?.note).toBe('update-available');
  expect(next?.latestVersion).toBe('2.0.0');
  const { installPath, latestVersion, disclosed, contentHash } = next!;
  const update = {
    apply: true,
    projectPath,
    targets: [{ installPath, latestVersion, disclosed, contentHash }],
  };
  const held = await owner.call('post', '/api/marketplace/updates', 'direct').send(update);
  expect(held.status).toBe(428);
  expect(await selectorForResource()).toBe(original);
  const confirmed = await owner.confirm(held.body.heldActionId, 'direct');
  expect(confirmed.body).toMatchObject({
    ok: true,
    status: 200,
    result: { checks: [{ applied: { ok: true, version: '2.0.0' } }] },
  });

  expect(await reader.readInstalledHomeSkillText(deps, scope, original!)).toBeUndefined();
  const fresh = await selectorForResource();
  expect(fresh).toBeDefined();
  expect(fresh).not.toBe(original);
  expect(await reader.readInstalledHomeSkillText(deps, scope, fresh!)).toBe('Replacement fixture');

  await f.replaceSource({ version: '3.0.0', commit: 'c'.repeat(40) });
  await expect(
    f.installer.update({ ...f.req, installRoot: installPath, approvedContentHash: contentHash! })
  ).rejects.toThrow('different files');
  expect(await selectorForResource()).toBe(fresh);

  const ordinary = await planUpdate();
  expect(ordinary.checks[0]).toMatchObject({
    status: 'update-available',
    latestVersion: '3.0.0',
  });
  const applied = await updater.applyPlan(
    ordinary,
    new Map([[installPath, ordinary.checks[0]!.disclosed ?? null]])
  );
  expect(applied.checks[0]?.applied).toMatchObject({ ok: true, version: '3.0.0' });
  expect(await reader.readInstalledHomeSkillText(deps, scope, fresh!)).toBeUndefined();
  expect(await selectorForResource()).toBeUndefined();
});
