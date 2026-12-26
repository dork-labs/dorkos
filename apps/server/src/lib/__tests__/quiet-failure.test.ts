/**
 * The settings reads whose failure can quote private text (an agent's instructions, a card, the
 * sign-in store): the caller hears only the server's own sentence, and the log gets the
 * capability's id and the error's class, never its words (DOR-4978).
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sql } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';

import { logger } from '../logger.js';
import { pendingApprovalsDomain } from '../../services/core/approvals/doors/approval-pending-capability.js';
import { ownerFactorsDomain } from '../../services/core/auth/factors/owner-factors-capability.js';
import { initAuth } from '../../services/core/auth/index.js';
import { instructionsViewDomain } from '../../services/core/runtime-doors/settings/instructions-view-capabilities.js';
import type { CapabilityDeps, CapabilityDomain } from '../../services/core/capabilities/index.js';

const MARKER = 'made-up private words';

/** The error class a broken dependency throws here, so its name is findable in the log. */
class BrokenStoreError extends Error {
  override name = 'BrokenStoreError';
}

const broken = () => {
  throw new BrokenStoreError(MARKER);
};

const deps = {
  logger: noopLogger,
  instructionsViewDeps: { template: broken, agent: broken },
  pendingApprovalDeps: {
    approvals: { pendingFolders: broken, listPending: broken },
    resolveProjects: broken,
  },
} as unknown as CapabilityDeps;

const context = {
  request: { callerFacts: { answeringFrom: async () => undefined, atThisComputer: true } },
};

/** Run one capability past its bars, and answer what it threw and everything it logged. */
async function failing(domain: CapabilityDomain, id: string, input: unknown) {
  const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined)
  );
  const capability = domain.capabilities.find((one) => one.id === id)!;
  const thrown: unknown = await capability
    .invoke(deps, input as never, context as never)
    .then(() => undefined)
    .catch((err: unknown) => err);
  const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
  return { thrown: thrown as Error & { payload?: unknown }, logged };
}

describe('a settings read that fails', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [instructionsViewDomain, 'instructions.view_template', {}],
    [instructionsViewDomain, 'instructions.view_agent', { agentId: 'made-up' }],
    [pendingApprovalsDomain, 'approvals.list_pending', {}],
  ] as const)(
    'keeps the error’s words out of the log and the answer',
    async (domain, id, input) => {
      const { thrown, logged } = await failing(domain, id, input);
      expect(thrown.payload).toMatchObject({ code: 'UNEXPECTED_FAILURE' });
      expect(`${thrown.message}${JSON.stringify(thrown.payload)}`).not.toContain(MARKER);
      expect(logged).toContain(id);
      expect(logged).toContain('BrokenStoreError');
      expect(logged).not.toContain(MARKER);
    }
  );

  it('says nothing of the store when the sign-in checks can’t be read', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-quiet-failure-'));
    try {
      const db = createTestDb();
      initAuth(db, home);
      db.run(
        sql`INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('made-up', 'Ada', 'ada@example.com', 1, 0, 0)`
      );
      db.run(sql`DROP TABLE owner_factors`);
      const { thrown, logged } = await failing(ownerFactorsDomain, 'owner-factors.list', {});
      expect(thrown.payload).toMatchObject({ code: 'UNEXPECTED_FAILURE' });
      expect(logged).toContain('owner-factors.list');
      expect(logged).not.toMatch(/owner_factors|no such table/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
