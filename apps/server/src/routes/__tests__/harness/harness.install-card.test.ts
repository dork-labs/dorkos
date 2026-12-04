/**
 * Sync now while a marketplace install's hook card is still on screen
 * (DOR-3436).
 *
 * An install projects, raises a card for a package's hooks, and projects again
 * once a person answers. The install used to hold the repository's project lock
 * across that wait, and `POST /api/harness/syncs` takes the same lock, so Sync
 * now hung behind a card nobody had answered for as long as the approval window
 * (two hours). Every case here keeps an install's card open, clicks Sync now
 * through the REAL router, and then answers the card in one of the ways a person
 * can: yes, no, too late, or while somebody else holds the repository.
 *
 * **The seeded red.** On a base where `runAutoProjection` holds one
 * `withProjectLock` turn across its card, the Sync now in each of the first
 * three cases never answers and the case times out.
 *
 * Setup and why the rest is real: `harness.fixtures.ts`.
 *
 * @module routes/__tests__/harness/harness.install-card
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// Computer-side code reads agent facts through the port, wired as boot does.
import '../../../services/core/agent-identity/__tests__/wire-test-facts.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
import { runAutoProjection } from '../../../services/harness/auto-project.js';
import {
  projectLockQueueDepth,
  withProjectLock,
} from '../../../services/harness/project-with-consent.js';
import {
  HOOK_PROJECTION_CAPABILITY_ID,
  createComputerAsks,
  type HookApprovalGateway,
} from '../../../services/core/approvals/computer-asks/index.js';
import { _internal as cardInternal } from '../../../services/core/approvals/computer-asks/hook-card-ask.js';
import type { ApprovalConsumeResult } from '../../../services/core/approvals/approval-service.js';
import { wireTestConsent } from '../../../services/core/approvals/computer-asks/__tests__/wire-test-asks.js';
import {
  gateway as syncGateway,
  paths,
  stageSyncProject,
  syncProject,
  useHarnessRoutes,
} from './harness.fixtures.js';

/**
 * The config store both halves read: the install trigger through
 * `configManager`, and the space side's consent writes through
 * {@link wireTestConsent}, so a yes or a no recorded by the card is what the
 * install's second pass reads back.
 */
const consent: { harness: UserConfig['harness']; permissions: UserConfig['permissions'] } = {
  harness: UserConfigSchema.shape.harness.parse(undefined),
  permissions: UserConfigSchema.shape.permissions.parse(undefined),
};

vi.mock('../../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => {
      if (key === 'auth') return { enabled: false };
      if (key === 'runtimes') return { default: 'claude-code' };
      if (key === 'harness') return { ...consent.harness, autoSync: true };
      if (key === 'permissions') return consent.permissions;
      throw new Error(`unexpected config read: ${key}`);
    },
    set: (key: string) => {
      throw new Error(`unexpected config write: ${key}`);
    },
  },
}));

useHarnessRoutes();

/** The shipped poll interval, restored after the suite speeds it up. */
const DEFAULT_POLL_MS = cardInternal.pollIntervalMs;

/** How a person can answer a card, plus not at all. */
type Answer = 'pending' | 'granted' | 'denied' | 'expired';

/**
 * The install's approval gateway: every card stays open until the case answers
 * it, the way a card sits on screen until a person looks.
 */
function heldCard() {
  let answer: Answer = 'pending';
  const requested: string[] = [];
  const gateway: HookApprovalGateway = {
    request: (input) => {
      requested.push(
        input.packageRequest?.kind === 'hooks' ? input.packageRequest.request.packageName : '?'
      );
      return {
        approvalId: `install-approval-${requested.length}`,
        token: `install-token-${requested.length}`,
        expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
      };
    },
    consume: (token): ApprovalConsumeResult => {
      if (answer === 'pending') {
        return {
          outcome: 'pending',
          approvalId: token,
          expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
        };
      }
      if (answer === 'granted') {
        return {
          outcome: 'granted',
          approvalId: token,
          capabilityId: HOOK_PROJECTION_CAPABILITY_ID,
        };
      }
      return { outcome: answer, approvalId: token };
    },
  };
  return {
    gateway,
    requested,
    answer: (next: Answer) => {
      answer = next;
    },
  };
}

/** Install `acme` into `repo` and wait until its card is on screen. */
async function installWithOpenCard(repo: string) {
  const card = heldCard();
  const install = runAutoProjection(
    { projectPath: repo, packageName: 'acme', action: 'install' },
    { dorkHome: paths.dorkHome, asks: createComputerAsks(card.gateway) }
  );
  await vi.waitFor(() => expect(card.requested).toEqual(['acme']), { timeout: 2_000 });
  return { card, install };
}

/** The hooks file Codex reads, where an allowed package's hooks land. */
const codexHooks = (repo: string) => join(repo, '.codex', 'hooks.json');

/**
 * Sync now while the install's card is open: it answers, raises no second card
 * for the package, and names the package as waiting on a person.
 */
async function syncWhileCardIsOpen(repo: string): Promise<void> {
  const res = await syncProject(repo);

  expect(res.status).toBe(200);
  // The install's card is the one on screen; Sync now does not stack another.
  expect(res.body.askedAbout).toEqual([]);
  expect(syncGateway.requested).toEqual([]);
  // Everything else synced, and the package still waiting is named.
  expect(res.body.status.state).toBe('ready');
  expect(res.body.status.pendingApproval).toEqual([
    expect.objectContaining({ packageName: 'acme', reason: 'unasked' }),
  ]);
  expect(existsSync(join(repo, '.claude', 'skills', 'acme__greet'))).toBe(true);
  expect(existsSync(codexHooks(repo))).toBe(false);
}

describe('Sync now while an install’s hook card waits (DOR-3436)', () => {
  beforeAll(() => wireTestConsent(consent));

  beforeEach(() => {
    cardInternal.pollIntervalMs = 5;
    consent.harness = UserConfigSchema.shape.harness.parse(undefined);
  });

  afterEach(() => {
    cardInternal.pollIntervalMs = DEFAULT_POLL_MS;
  });

  it(
    'answers at once, and the install picks the package up when the card is allowed',
    {
      timeout: 6_000,
    },
    async () => {
      const repo = stageSyncProject('card-granted', { plugin: true });
      const { card, install } = await installWithOpenCard(repo);

      await syncWhileCardIsOpen(repo);

      card.answer('granted');
      await install;

      expect(readFileSync(codexHooks(repo), 'utf8')).toContain('echo acme');
      expect(consent.harness.approvedHooks).toHaveLength(1);
      expect(projectLockQueueDepth(repo)).toBe(0);
    }
  );

  it('answers at once, and a no ends the install without a hang', { timeout: 6_000 }, async () => {
    const repo = stageSyncProject('card-denied', { plugin: true });
    const { card, install } = await installWithOpenCard(repo);

    await syncWhileCardIsOpen(repo);

    card.answer('denied');
    await install;

    expect(existsSync(codexHooks(repo))).toBe(false);
    expect(consent.harness.refusedHooks).toHaveLength(1);
    expect(consent.harness.approvedHooks).toHaveLength(0);
    expect(projectLockQueueDepth(repo)).toBe(0);
  });

  it(
    'answers at once, and after the card expires the next Sync now asks again',
    {
      timeout: 6_000,
    },
    async () => {
      const repo = stageSyncProject('card-expired', { plugin: true });
      const { card, install } = await installWithOpenCard(repo);

      await syncWhileCardIsOpen(repo);

      card.answer('expired');
      await install;

      // Nobody decided, so nobody said no: nothing is recorded either way.
      expect(existsSync(codexHooks(repo))).toBe(false);
      expect(consent.harness.refusedHooks).toHaveLength(0);
      expect(consent.harness.approvedHooks).toHaveLength(0);

      // The card Sync now raises here never gets an answer; end it so its wait
      // does not outlive the case.
      const res = await syncProject(repo);
      vi.spyOn(syncGateway, 'consume').mockReturnValue({
        outcome: 'expired',
        approvalId: 'approval-1',
      } as ApprovalConsumeResult);

      expect(res.status).toBe(200);
      expect(res.body.askedAbout).toEqual(['acme']);
      expect(syncGateway.requested).toEqual(['acme']);
    }
  );

  it(
    'a yes given while another projection holds the repository waits its turn and still lands',
    {
      timeout: 6_000,
    },
    async () => {
      const repo = stageSyncProject('card-late', { plugin: true });
      const { card, install } = await installWithOpenCard(repo);

      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const turn = withProjectLock(repo, () => held);
      card.answer('granted');

      // The install's second pass queues behind the turn rather than writing
      // into it, and the hooks are not there yet.
      await vi.waitFor(() => expect(projectLockQueueDepth(repo)).toBe(2), { timeout: 2_000 });
      expect(existsSync(codexHooks(repo))).toBe(false);

      release();
      await turn;
      await install;

      expect(readFileSync(codexHooks(repo), 'utf8')).toContain('echo acme');
      expect(projectLockQueueDepth(repo)).toBe(0);
    }
  );
});
