/**
 * Undoing an agent's access change gives back the access it gave up, so it
 * waits for the owner to confirm it's them (DOR-4355). The change itself only
 * ever narrows, and is made by the agent's own tools, not by this door.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import { env } from '../../env.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';
import { connectionRequestDomain } from '../../services/connectors/owner-requests/owner-request-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';
import { accessChangeReads } from '../../services/connectors/access/access-change-ledger.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const UNDO = '/api/connectors/access-changes/change-a/reversal';

describe('access change undo confirmation', () => {
  const narrowing = { undo: vi.fn(async () => ({ undoId: 'undo-a' })) };
  const owner = frontDoorStepUpHarness(() => {
    const db = createDb(':memory:');
    runMigrations(db);
    const bar = {
      resolveOwner: () => OWNER,
      loginEnabled: () => true,
      trustedOrigins: () => [ORIGIN],
    };
    // The list and Undo are capabilities on the mount (DOR-4978).
    const doors = { ledger: accessChangeReads(db) } as unknown as ConnectionAccessDeps;
    const owned = {
      narrowing,
      cloudRefusalCode: managedCloudRefusalCode,
    } as unknown as ConnectionOwnerDeps;
    return [
      capabilityGroup(
        connectionAccessDomain,
        { connectionAccessDeps: doors },
        { accountDecision: bar }
      ),
      capabilityGroup(
        connectionRequestDomain,
        { connectionOwnerDeps: owned },
        { accountDecision: bar }
      ),
    ];
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['direct', 'own-tunnel', 'managed'] as const)(
    'holds an undo from %s until the owner confirms',
    async (via) => {
      const held = await owner.call('post', UNDO, via).send({});
      expect(held.status).toBe(428);
      expect(narrowing.undo).not.toHaveBeenCalled();
      expect((await owner.confirm(held.body.heldActionId, via, true)).body.code).toBe(
        'held_by_another_browser'
      );
      expect(narrowing.undo).not.toHaveBeenCalled();
      expect((await owner.confirm(held.body.heldActionId, via)).body).toMatchObject({
        ok: true,
        status: 200,
        result: { changeId: 'change-a', undoId: 'undo-a' },
      });
      expect(narrowing.undo).toHaveBeenCalledExactlyOnceWith(OWNER, 'change-a');
    }
  );

  it('keeps an undo from the network refused', async () => {
    const res = await owner.call('post', UNDO, 'lan').send({});
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(narrowing.undo).not.toHaveBeenCalled();
  });

  it('reads the changes at once', async () => {
    const res = await owner.call('get', '/api/connectors/access-changes', 'own-tunnel');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ changes: [], nextCursor: null });
  });
});
