/**
 * The world the account-card tests run in (DOR-3591, DOR-5626): the REAL
 * registry and MCP adapter, a REAL agent on disk, the real config, approvals
 * and audit trail. Shared by `agent-account-card*.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { readManifest, writeManifest } from '@dorkos/shared/manifest';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

import { operatorDomain } from '../operator-capabilities.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityInvocationContext,
  type CapabilityRegistry,
} from '../../capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import { ApprovalService } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { initBoundary } from '../../../../lib/boundary.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { AgentIdentity } from '../../agent-identity/index.js';
import { setAccountUsageStore } from '../../usage/current-usage-store.js';
import { installStore } from '../../usage/__tests__/account-ranking.fixtures.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { wireTestAsks } from '../../approvals/computer-asks/__tests__/wire-test-asks.js';
import { pinRegisteredFolderConfigsOnce } from '../../../runtimes/claude-code/folder-settings/pin-folder-configs.js';
import { createAccountToolReach } from '../../../../startup/agent-tool-reach/account-tool-reach.js';
import { resetApprovalSubjectResolvers } from '../../approvals/index.js';
import { resetPermissionGate } from '../../capabilities/index.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';

/** The agent doing the asking: another agent than the one it asks about (Q3). */
export const LEAD: AgentIdentity = {
  agentPath: '/projects/lead',
  displayName: 'Lead',
  createdAt: new Date().toISOString(),
};

export const SEED = {
  id: '01M054RMQAMZPXHWHRKPGY9Z87',
  name: 'deputy',
  displayName: 'Deputy',
  description: 'Reads the logs.',
  runtime: 'claude-code',
  account: 'work',
  capabilities: [],
  behavior: { responseMode: 'always' },
  registeredAt: '2026-08-16T00:00:00.000Z',
  registeredBy: 'test',
  personaEnabled: true,
  isSystem: false,
  mcpServers: [],
} as unknown as AgentManifest;

/** What each test reads, set fresh before it runs. */
export const world = {
  agentPath: '',
  registry: undefined as unknown as CapabilityRegistry,
  approvals: undefined as unknown as ApprovalService,
  recorded: [] as AuditEvent[],
};
let dorkHome: string;

export const ID = 'operator.update_agent_execution';
export const DEPS = { accountReach: createAccountToolReach() } as AgentToolDeps;

/** The doors an agent's call comes through (M3). */
export const DOORS: [string, Partial<CapabilityInvocationContext>][] = [
  ['in-session', { identity: LEAD, mcpServer: 'in-session' }],
  ['external /mcp', { identity: LEAD, mcpServer: 'external' }],
  ['HTTP invoke', { identity: LEAD }],
];

export async function call(
  args: Record<string, unknown>,
  context: Partial<CapabilityInvocationContext> = { identity: LEAD, mcpServer: 'in-session' }
): Promise<{ payload: Record<string, unknown>; isError: boolean }> {
  const result = await invokeCapabilityAsMcpResult(world.registry, ID, args, context);
  const block = result.content[0];
  if (!block || block.type !== 'text') throw new Error('expected a text content block');
  return { payload: JSON.parse(block.text), isError: result.isError === true };
}

/** Ask, have a person say yes, and present the token. */
export async function approved(args: Record<string, unknown>, between?: () => void) {
  const asked = await call(args);
  expect(asked.payload.status).toBe('approval_required');
  world.approvals.grant(String(asked.payload.approvalId));
  between?.();
  return call({ ...args, approvalToken: asked.payload.approvalToken });
}

export const onDisk = async () => (await readManifest(world.agentPath))!;
export const setMainSwitch = (on: boolean) =>
  configManager.set('runtimes', { ...configManager.get('runtimes'), agentsUseMainSignIn: on });

/**
 * Register the hooks every account-card test runs under: a real agent on disk
 * in a temp folder, the real config, registry, approvals and audit trail.
 */
export function useAccountCardWorld(): void {
  beforeAll(() => {
    dorkHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-card-home-')));
    initConfigManager(dorkHome);
  });

  beforeEach(async () => {
    world.agentPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-card-')));
    fs.mkdirSync(path.join(world.agentPath, '.dork'), { recursive: true });
    await writeManifest(world.agentPath, SEED);
    await initBoundary(world.agentPath);
    setMainSwitch(false);
    installStore([
      { id: 'work', weekly: 10 },
      { id: 'client', weekly: 20 },
      { id: 'main-row', isDefault: true, folder: '/home/me/.claude', weekly: 0 },
      { id: 'twin', folder: '/home/me/.claude', weekly: 0 },
      { id: 'spent', state: 'limited', weekly: 100 },
    ]);
    wireTestAsks(null);
    // Each test's agent existed at the upgrade, so the one-time step pins it as it stood.
    configManager.set('harness', {
      ...configManager.get('harness'),
      approvedFolderConfig: [],
      approvedFolderConfigParts: {},
      folderConfigPinned: false,
    });
    await pinRegisteredFolderConfigsOnce(async () => [
      { id: SEED.id, projectPath: world.agentPath },
    ]);

    world.registry = composeRegistry([operatorDomain], { logger: noopLogger, operatorDeps: DEPS });
    const db = createTestDb();
    world.approvals = new ApprovalService(db);
    const log = new AuditLog(db);
    world.recorded = [];
    log.observe((event) => world.recorded.push(event));
    initAuditTrail({
      log,
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: world.approvals });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    resetApprovalSubjectResolvers();
    resetChosenTurns();
    resetAuditTrail();
    setAccountUsageStore(undefined);
    vi.restoreAllMocks();
    fs.rmSync(world.agentPath, { recursive: true, force: true });
  });
}
