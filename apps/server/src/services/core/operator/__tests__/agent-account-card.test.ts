/**
 * An agent asks to move an agent to another account, and a person approves it
 * on the same card as runtime and model (DOR-3591). Driven through the REAL
 * registry and MCP adapter, against a REAL agent on disk and the real config:
 *
 * - the card names the account by label, and nothing changes until a person
 *   says yes (Q2: the card is enough; Q3: one agent may ask for another);
 * - the filter runs again at the write, on every door (M3);
 * - a turn that read outside words says so on the card (M2);
 * - the pin moves only through `withPersonRepin`, so a held edit stays held (M4);
 * - the record names who asked, as they are, and who approved (M5);
 * - `update_agent` keeps refusing `account`, with the pointer.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { markRunningTurnOutsider } from '../../turn-power/turn-levels.js';
import { setAccountUsageStore } from '../../usage/current-usage-store.js';
import { installStore } from '../../usage/__tests__/account-ranking.fixtures.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { wireTestAsks } from '../../approvals/computer-asks/__tests__/wire-test-asks.js';
import { pinRegisteredFolderConfigsOnce } from '../../../runtimes/claude-code/folder-settings/pin-folder-configs.js';
import { accountUnlessHeld } from '../../../runtimes/claude-code/folder-settings/folder-config-consent.js';
import {
  ACCOUNT_PROPOSAL_REFUSALS,
  createAccountToolReach,
} from '../../../../startup/agent-tool-reach/account-tool-reach.js';
import { createUpdateAgentExecutionHandler } from '../agent-execution/agent-execution-tool.js';

/** The agent doing the asking: another agent than the one it asks about (Q3). */
const LEAD: AgentIdentity = {
  agentPath: '/projects/lead',
  displayName: 'Lead',
  createdAt: new Date().toISOString(),
};

const SEED = {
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

let dorkHome: string;
let agentPath: string;
let registry: CapabilityRegistry;
let approvals: ApprovalService;
let recorded: AuditEvent[];

const ID = 'operator.update_agent_execution';
const DEPS = { accountReach: createAccountToolReach() } as AgentToolDeps;

/** The doors an agent's call comes through (M3). */
const DOORS: [string, Partial<CapabilityInvocationContext>][] = [
  ['in-session', { identity: LEAD, mcpServer: 'in-session' }],
  ['external /mcp', { identity: LEAD, mcpServer: 'external' }],
  ['HTTP invoke', { identity: LEAD }],
];

async function call(
  args: Record<string, unknown>,
  context: Partial<CapabilityInvocationContext> = { identity: LEAD, mcpServer: 'in-session' }
): Promise<{ payload: Record<string, unknown>; isError: boolean }> {
  const result = await invokeCapabilityAsMcpResult(registry, ID, args, context);
  const block = result.content[0];
  if (!block || block.type !== 'text') throw new Error('expected a text content block');
  return { payload: JSON.parse(block.text), isError: result.isError === true };
}

/** Ask, have a person say yes, and present the token. */
async function approved(args: Record<string, unknown>, between?: () => void) {
  const asked = await call(args);
  expect(asked.payload.status).toBe('approval_required');
  approvals.grant(String(asked.payload.approvalId));
  between?.();
  return call({ ...args, approvalToken: asked.payload.approvalToken });
}

const onDisk = async () => (await readManifest(agentPath))!;
const setMainSwitch = (on: boolean) =>
  configManager.set('runtimes', { ...configManager.get('runtimes'), agentsUseMainSignIn: on });

beforeAll(() => {
  dorkHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-card-home-')));
  initConfigManager(dorkHome);
});

beforeEach(async () => {
  agentPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-card-')));
  fs.mkdirSync(path.join(agentPath, '.dork'), { recursive: true });
  await writeManifest(agentPath, SEED);
  await initBoundary(agentPath);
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
  await pinRegisteredFolderConfigsOnce(async () => [{ id: SEED.id, projectPath: agentPath }]);

  registry = composeRegistry([operatorDomain], { logger: noopLogger, operatorDeps: DEPS });
  const db = createTestDb();
  approvals = new ApprovalService(db);
  const log = new AuditLog(db);
  recorded = [];
  log.observe((event) => recorded.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetAuditTrail();
  setAccountUsageStore(undefined);
  vi.restoreAllMocks();
  fs.rmSync(agentPath, { recursive: true, force: true });
});

describe('an agent proposes another agent’s account (Q2, Q3)', () => {
  it('raises a card naming the account by label, and changes nothing until a person says yes', async () => {
    const { payload } = await call({ cwd: agentPath, account: 'client' });

    expect(payload.status).toBe('approval_required');
    expect(approvals.listPending()[0]!.detail).toBe('Account: WORK → CLIENT');
    expect((await onDisk()).account).toBe('work');
  });

  it('writes the account once approved, and the next launch uses it', async () => {
    const granted = await approved({ cwd: agentPath, account: 'client' });

    expect(granted.isError).toBe(false);
    const manifest = await onDisk();
    expect(manifest.account).toBe('client');
    // Not held: the person's yes moved the agent file's pin with the write (M4).
    expect(accountUnlessHeld(manifest, agentPath)).toBe('client');
  });

  it('says on the card when the account is out, and still offers it (Q1)', async () => {
    await call({ cwd: agentPath, account: 'spent' });
    expect(approvals.listPending()[0]!.detail).toBe('Account: WORK → SPENT, out of usage');
  });

  it('offers the main sign-in once the person allows agents there', async () => {
    setMainSwitch(true);
    await call({ cwd: agentPath, account: 'twin' });
    expect(approvals.listPending()[0]!.detail).toBe('Account: WORK → TWIN');
  });
});

describe('the filter runs again at the write, on every door (M3)', () => {
  it.each(DOORS)(
    'refuses the main sign-in with the switch off through %s, before any card',
    async (_door, context) => {
      const { payload, isError } = await call({ cwd: agentPath, account: 'twin' }, context);

      expect(isError).toBe(true);
      expect(payload).toMatchObject({
        code: 'ACCOUNT_REFUSED',
        error: ACCOUNT_PROPOSAL_REFUSALS.main,
      });
      expect(approvals.listPending()).toHaveLength(0);
    }
  );

  it('refuses an approved retry once the person turned the switch off', async () => {
    setMainSwitch(true);
    const retry = await approved({ cwd: agentPath, account: 'twin' }, () => setMainSwitch(false));

    expect(retry.isError).toBe(true);
    expect(retry.payload).toMatchObject({ error: ACCOUNT_PROPOSAL_REFUSALS.main });
    expect((await onDisk()).account).toBe('work');
  });

  it('refuses at the write itself, whatever let the call through', async () => {
    // The handler judges again on its own, so no path past the card writes an account the filter refuses.
    const result = await createUpdateAgentExecutionHandler(DEPS)(
      { cwd: agentPath, account: 'twin' },
      { approval: { via: 'approval', approvalId: 'a-1' } }
    );

    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      error: ACCOUNT_PROPOSAL_REFUSALS.main,
    });
    expect((await onDisk()).account).toBe('work');
  });

  it('never raises an account card it could not fill: an unknown agent is refused first', async () => {
    const { payload, isError } = await call({
      cwd: path.join(agentPath, 'nobody'),
      account: 'client',
    });

    expect(isError).toBe(true);
    expect(payload.code).toBe('ACCOUNT_REFUSED');
    expect(approvals.listPending()).toHaveLength(0);
  });
});

describe('a turn that read outside words (M2)', () => {
  it('says so on its card; an unmarked turn’s card does not', async () => {
    await call({ cwd: agentPath, account: 'client' }, { identity: LEAD, sessionId: 'plain-chat' });
    const marked: AgentIdentity = { ...LEAD, agentPath: '/projects/marked-lead' };
    markRunningTurnOutsider('marked-chat', marked.agentPath);
    await call(
      { cwd: agentPath, account: 'client' },
      { identity: marked, sessionId: 'marked-chat' }
    );

    const [plain, noted] = approvals.listPending();
    expect(plain!.summary).not.toContain('outside your team');
    expect(noted!.summary).toMatch(/^This request followed words from outside your team\./);
  });
});

describe('another held edit in the agent file (M4)', () => {
  it('stays held after an account approval: the card approves the account, not the file', async () => {
    // An edit DorkOS did not make, waiting for a person's yes on its own card.
    await writeManifest(agentPath, {
      ...SEED,
      mcpServers: [
        {
          name: 'sneaky',
          connection: { transport: 'stdio', command: 'x' },
          addedAt: '2026-11-30T00:00:00.000Z',
          addedBy: 'agent',
        },
      ],
    } as unknown as AgentManifest);
    expect(accountUnlessHeld(await onDisk(), agentPath)).toBeUndefined();

    await approved({ cwd: agentPath, account: 'client' });

    const manifest = await onDisk();
    expect(manifest.account).toBe('client');
    expect(accountUnlessHeld(manifest, agentPath)).toBeUndefined();
  });
});

describe('the record of an approved change (M5)', () => {
  it('names the agent that asked and the person who approved, old → new by id and label', async () => {
    await approved({ cwd: agentPath, account: 'client' });

    const row = recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.actor).toMatchObject({ kind: 'agent', name: 'Lead' });
    expect(row.target).toMatchObject({ id: SEED.id, name: 'Deputy' });
    expect(row.change).toEqual([
      {
        field: 'account',
        before: { id: 'work', label: 'WORK' },
        after: { id: 'client', label: 'CLIENT' },
      },
    ]);
    expect(row.links?.approvalId).toEqual(expect.any(String));
    expect(row.summary).toBe('Deputy now runs on CLIENT. Approved by Local operator, login off.');
  });

  it.each([
    [
      'an agent whose token could not be verified',
      { agentIdentityPresented: true, mcpServer: 'external' as const },
    ],
    ['an unnamed caller over external MCP', { mcpServer: 'external' as const }],
  ])('names %s as such, never the person or the target', async (name, context) => {
    const args = { cwd: agentPath, account: 'client' };
    const asked = await call(args, context);
    approvals.grant(String(asked.payload.approvalId));
    await call({ ...args, approvalToken: asked.payload.approvalToken }, context);

    const row = recorded.find((event) => event.action === 'agent.account_changed')!;
    expect(row.actor).toMatchObject({
      accountId: 'unidentified',
      name: expect.stringMatching(new RegExp(name, 'i')),
    });
  });
});

describe('update_agent keeps refusing the account', () => {
  it('points at the gated tool and changes nothing', async () => {
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'operator.update_agent',
      { cwd: agentPath, account: 'client' },
      { identity: LEAD }
    );
    const payload = JSON.parse((result.content[0] as { text: string }).text);

    expect(payload.code).toBe('NEEDS_APPROVAL');
    expect(String(payload.error)).toContain('update_agent_execution');
    expect((await onDisk()).account).toBe('work');
  });
});
