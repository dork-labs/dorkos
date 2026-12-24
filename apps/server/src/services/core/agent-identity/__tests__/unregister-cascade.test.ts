import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { Logger } from '@dorkos/shared/logger';
import { AgentIdentityService } from '../agent-identity-service.js';
import { createAgentIdentityUnregisterCascade } from '../unregister-cascade.js';
import { agents, agentPauses } from '@dorkos/db';
import { initAgentPause, resetAgentPause } from '../../../mesh/pause/agent-pause.js';
import { createPauseService } from '../../../mesh/pause/__tests__/pause-service.fixtures.js';

const AGENT_PATH = '/projects/researcher';

function buildLogger(): Pick<Logger, 'info' | 'warn'> {
  return { info: vi.fn(), warn: vi.fn() };
}

/**
 * Before DOR-490, `AgentIdentityService.revoke` had zero production callers:
 * deleting or unregistering an agent had no effect on its identity tokens,
 * which kept resolving past the operator's own removal, bounded only by their
 * idle/absolute expiry clocks. This proves the `MeshCore.onUnregister`
 * cascade actually calls it.
 */
describe('createAgentIdentityUnregisterCascade', () => {
  let db: Db;
  let service: AgentIdentityService;
  let logger: Pick<Logger, 'info' | 'warn'>;

  beforeEach(() => {
    db = createTestDb();
    service = new AgentIdentityService(db);
    logger = buildLogger();
  });

  it('revokes every live token for the unregistered agent', async () => {
    const token = await service.mint({ agentPath: AGENT_PATH, displayName: 'Researcher' });
    expect(await service.resolve(token)).toBeDefined();

    const cascade = createAgentIdentityUnregisterCascade(() => service, logger);
    cascade('agent-1', AGENT_PATH);
    // The cascade fires the revoke and reports async — give the microtask a turn.
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalled());

    // Marked revoked rather than erased (DOR-486): every gate fails closed on
    // the mark, where `undefined` would have read as "unidentified" and bought
    // the widest tier ceiling there is.
    expect(await service.resolve(token)).toMatchObject({ inactive: 'revoked' });
    expect(await service.describeAgent(AGENT_PATH)).toMatchObject({ inactive: 'revoked' });
  });

  it('leaves other agents untouched', async () => {
    const mine = await service.mint({ agentPath: AGENT_PATH, displayName: 'Researcher' });
    const theirs = await service.mint({ agentPath: '/projects/other', displayName: 'Other' });

    const cascade = createAgentIdentityUnregisterCascade(() => service, logger);
    cascade('agent-1', AGENT_PATH);
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalled());

    expect(await service.resolve(mine)).toMatchObject({ inactive: 'revoked' });
    const other = await service.resolve(theirs);
    expect(other?.inactive).toBeUndefined();
  });

  it('is a silent no-op when no identity service is configured', () => {
    const cascade = createAgentIdentityUnregisterCascade(() => undefined, logger);
    expect(() => cascade('agent-1', AGENT_PATH)).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('never says nothing was there when an agent held no tokens', async () => {
    const cascade = createAgentIdentityUnregisterCascade(() => service, logger);
    cascade('agent-1', '/projects/never-minted');
    // revoke() resolves 0; the info line is conditional on count > 0, so
    // nothing should be logged for an agent that never minted a token. Give
    // its promise chain a turn before asserting.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reports a revoke failure as a warning rather than throwing', async () => {
    const failingService = { revoke: vi.fn().mockRejectedValue(new Error('db is gone')) };
    const cascade = createAgentIdentityUnregisterCascade(
      () => failingService as unknown as AgentIdentityService,
      logger
    );

    expect(() => cascade('agent-1', AGENT_PATH)).not.toThrow();
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled());
    expect(logger.warn).toHaveBeenCalledWith(
      '[AgentIdentity] Could not revoke tokens for an unregistered agent',
      expect.objectContaining({ agentId: 'agent-1', reason: 'db is gone' })
    );
  });

  it('drops the pause of an unregistered agent, so nothing outlives it', async () => {
    const now = new Date().toISOString();
    db.insert(agents)
      .values({
        id: 'agent-1',
        name: 'researcher',
        runtime: 'claude-code',
        projectPath: AGENT_PATH,
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    const pauses = createPauseService({ db });
    initAgentPause(pauses);
    try {
      await pauses.pause('agent-1', { accountId: 'install:x', kind: 'person', name: 'Owner' });
      expect(db.select().from(agentPauses).all()).toHaveLength(1);

      createAgentIdentityUnregisterCascade(
        () => undefined,
        logger,
        (id) => pauses.forget(id)
      )('agent-1', AGENT_PATH);

      expect(pauses.isPaused('agent-1')).toBeUndefined();
      expect(db.select().from(agentPauses).all()).toEqual([]);
    } finally {
      resetAgentPause();
    }
  });
});
