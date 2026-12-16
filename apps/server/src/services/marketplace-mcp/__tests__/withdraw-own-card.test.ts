/**
 * An agent takes back a marketplace card it raised and no longer needs
 * (DOR-4965). Every install, update, uninstall and create-package answer that
 * raises a card hands the agent that card's approvalId next to its
 * confirmationToken, and `withdraw_approval_request` on that id takes the card
 * down — which needs the card to record the asking agent's verified home, not
 * only its display label.
 *
 * Driven through the real approval store, the real token provider and the real
 * `approvals.withdraw` capability, so the id the agent is given is the id the
 * withdrawal accepts.
 *
 * @vitest-environment node
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { ApprovalService } from '../../core/approvals/index.js';
import { approvalsDomain } from '../../core/approvals/approval-withdraw-capability.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/registry.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { AgentIdentity } from '../../core/agent-identity/agent-identity-service.js';
import type { CapabilityDeps } from '../../core/capabilities/index.js';
import type { InstallerLike } from '../../marketplace/installer/marketplace-installer.js';
import { TokenConfirmationProvider } from '../confirmation-provider.js';
import { marketplaceDomain } from '../marketplace-capabilities.js';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import { createInstallHandler } from '../tool-install.js';

const ANA: AgentIdentity = {
  agentPath: '/agents/ana',
  displayName: 'Ana',
  createdAt: new Date().toISOString(),
};
const BEN: AgentIdentity = { ...ANA, agentPath: '/agents/ben', displayName: 'Ben' };

/** An empty permission preview: this file is about the card, not the effects. */
const EMPTY_PREVIEW = {
  fileChanges: [],
  extensions: [],
  hooks: [],
  unreadableHooks: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
  skippedLinks: [],
  unreadableDeclarations: [],
  npmDependencies: [],
  schedules: [],
  secrets: [],
  externalHosts: [],
  requires: [],
  conflicts: [],
};

/** What a `requires_confirmation` answer carries. */
interface Pending {
  status: string;
  confirmationToken: string;
  approvalId: string;
  message: string;
}

/** Parse the JSON payload out of an MCP text-content result. */
function payload<T>(result: unknown): T {
  return JSON.parse((result as { content: { text: string }[] }).content[0]!.text) as T;
}

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

let db: Db;
let approvals: ApprovalService;
let provider: TokenConfirmationProvider;
let withdrawals: CapabilityRegistry;

beforeEach(() => {
  db = createTestDb();
  approvals = new ApprovalService(db);
  provider = new TokenConfirmationProvider(approvals);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  withdrawals = composeRegistry([approvalsDomain], { logger, approvalWithdrawDeps: { db } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Withdraw a card as the given agent, through the real capability. */
function withdrawAs(identity: AgentIdentity, approvalId: string) {
  return withdrawals.invoke(
    'approvals.withdraw',
    { approvalId },
    { identity, retryChannel: 'mcp-argument' }
  );
}

/** Assert the answer names the one waiting card, then withdraw it as Ana. */
async function expectWithdrawable(answer: Pending): Promise<void> {
  expect(answer.status).toBe('requires_confirmation');
  const waiting = approvals.listPending();
  expect(waiting).toHaveLength(1);
  expect(answer.approvalId).toBe(waiting[0]!.approvalId);
  expect(answer.message).toContain('withdraw_approval_request');

  await expect(withdrawAs(BEN, answer.approvalId)).rejects.toMatchObject({
    payload: { code: 'not_yours' },
  });
  await expect(withdrawAs(ANA, answer.approvalId)).resolves.toMatchObject({
    status: 'withdrawn',
    approvalId: answer.approvalId,
  });
  expect(approvals.listPending()).toHaveLength(0);
}

/** A registry bag for the marketplace capabilities over the real provider. */
function marketplaceDeps(overrides: Partial<MarketplaceMcpDeps> = {}): CapabilityDeps {
  const deps = {
    dorkHome: mkdtempSync(join(tmpdir(), 'withdraw-card-home-')),
    installer: {} as MarketplaceMcpDeps['installer'],
    sourceManager: {} as MarketplaceMcpDeps['sourceManager'],
    fetcher: {} as MarketplaceMcpDeps['fetcher'],
    cache: {} as MarketplaceMcpDeps['cache'],
    uninstallFlow: { uninstall: vi.fn() } as unknown as MarketplaceMcpDeps['uninstallFlow'],
    updateFlow: {} as MarketplaceMcpDeps['updateFlow'],
    confirmationProvider: provider,
    onPluginsChanged: vi.fn(),
    consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    logger,
    ...overrides,
  } satisfies MarketplaceMcpDeps;
  return { logger, marketplaceDeps: deps };
}

/** Invoke one marketplace capability, as Ana unless told otherwise, with no standing yes. */
async function invoke(
  id: string,
  input: unknown,
  options: { identity?: AgentIdentity; deps?: Partial<MarketplaceMcpDeps> } = { identity: ANA }
): Promise<Pending> {
  const capability = marketplaceDomain.capabilities.find((c) => c.id === id)!;
  // A capability hands back the tool's payload already unwrapped.
  return (await capability.invoke(
    marketplaceDeps(options.deps),
    capability.input.parse(input),
    options.identity ? { identity: options.identity } : {}
  )) as Pending;
}

/** An update flow with one newer version waiting, and nothing installed on disk. */
function updateFlowOffering(): MarketplaceMcpDeps['updateFlow'] {
  const check = {
    packageName: 'flow',
    installPath: '/home/.dork/plugins/flow',
    type: 'plugin',
    scope: 'global',
    installedVersion: '1.0.0',
    latestVersion: '1.2.0',
    status: 'update-available',
    contentHash: 'sha256:sample',
    disclosed: {
      hooks: [],
      schedules: [],
      mcpServers: [],
      lspServers: [],
      monitors: [],
      executables: [],
      skillTools: [],
      skillCommands: [],
    },
  };
  return {
    planInstallations: vi.fn(async () => ({ checks: [check] })),
    applyPlan: vi.fn(),
  } as unknown as MarketplaceMcpDeps['updateFlow'];
}

describe('a marketplace card the agent raised can be withdrawn by the id it was given', () => {
  it('uninstall', async () => {
    await expectWithdrawable(await invoke('marketplace.uninstall', { name: 'sample-pack' }));
  });

  it('create_package', async () => {
    await expectWithdrawable(
      await invoke('marketplace.create_package', {
        name: 'sample-pack',
        type: 'plugin',
        description: 'A sample package.',
      })
    );
  });

  it('install, and a retry while it waits names the same card', async () => {
    const installer: InstallerLike = {
      preview: vi.fn().mockResolvedValue({
        preview: EMPTY_PREVIEW,
        manifest: { name: 'sample-pack', version: '1.0.0', type: 'plugin' },
        packagePath: mkdtempSync(join(tmpdir(), 'withdraw-card-staged-')),
      }),
      install: vi.fn(),
      previewRevert: vi.fn(),
      revert: vi.fn(),
      update: vi.fn(),
      resolveLatest: vi.fn(),
    };
    const handler = createInstallHandler({
      installer,
      confirmationProvider: provider,
      onPluginsChanged: () => {},
      consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    } as unknown as MarketplaceMcpDeps);
    const context = { requestedBy: 'Ana', requestedByPath: ANA.agentPath };

    const first = payload<Pending>(await handler({ name: 'sample-pack' }, context));
    const retry = payload<Pending>(
      await handler({ name: 'sample-pack', confirmationToken: first.confirmationToken }, context)
    );
    expect(retry.approvalId).toBe(first.approvalId);
    await expectWithdrawable(retry);

    // The withdrawn card can no longer be spent.
    const after = payload<{ status: string }>(
      await handler({ name: 'sample-pack', confirmationToken: first.confirmationToken }, context)
    );
    expect(after.status).toBe('declined');
    expect(installer.install).not.toHaveBeenCalled();
  });

  it('update', async () => {
    const updateFlow = updateFlowOffering();
    await expectWithdrawable(
      await invoke('marketplace.update', { apply: true }, { identity: ANA, deps: { updateFlow } })
    );
    expect(updateFlow.applyPlan).not.toHaveBeenCalled();
  });

  it('records no asker for a caller DorkOS cannot name, so nobody can withdraw its card', async () => {
    const answer = await invoke('marketplace.uninstall', { name: 'sample-pack' }, {});
    expect(answer.approvalId).toBe(approvals.listPending()[0]!.approvalId);
    await expect(withdrawAs(ANA, answer.approvalId)).rejects.toMatchObject({
      payload: { code: 'no_requester' },
    });
    expect(approvals.listPending()).toHaveLength(1);
  });

  it('names the new card when a stale token makes DorkOS ask again', async () => {
    const asked = await provider.requestInstallConfirmation({
      packageName: 'sample-pack',
      operation: 'uninstall',
      requestedByPath: ANA.agentPath,
    });
    if (asked.status !== 'pending') throw new Error('expected pending');
    // The same token, presented for a different action, raises a second card.
    const reasked = await provider.resolveToken(asked.token, {
      packageName: 'other-pack',
      operation: 'uninstall',
      requestedByPath: ANA.agentPath,
    });
    if (reasked.status !== 'pending') throw new Error('expected pending');
    expect(reasked.approvalId).not.toBe(asked.approvalId);
    expect(approvals.listPending().map((p) => p.approvalId)).toContain(reasked.approvalId);
    await expect(withdrawAs(ANA, reasked.approvalId)).resolves.toMatchObject({
      status: 'withdrawn',
    });
  });
});
