/**
 * Marking moved agents again is a raise the owner confirms first, and the card
 * names each agent and the folder it is in now: that folder is what the yes
 * counts for (Security, draft 10).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPermissionsRoutes } from '../permissions.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { OwnerMadeRecord } from '../../services/core/permissions/owner-made-record.js';
import { setOwnerMadeWrites } from '../../services/core/permissions/owner-made-writes.js';
import { createPermissionWorld } from '../../services/core/permissions/__tests__/permission-fixtures.js';

describe('marking moved agents again', () => {
  let dir: string;
  let registry: Map<string, string>;
  let record: OwnerMadeRecord;
  const owner = frontDoorStepUpHarness(() => {
    const world = createPermissionWorld({ preset: 'trusted' });
    return [
      {
        path: '/api',
        routes: createPermissionsRoutes({ permissions: world.service, isLoginEnabled: () => true }),
      },
    ];
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-made-moved-'));
    registry = new Map([
      ['harbor', '/work/harbor'],
      ['kestrel', '/work/kestrel'],
    ]);
    record = new OwnerMadeRecord({
      file: path.join(dir, 'owner-made-agents.json'),
      logger: { warn: vi.fn() },
      agentAt: (folder) => {
        for (const [id, at] of registry) if (at === folder) return { id };
        return undefined;
      },
    });
    setOwnerMadeWrites({
      record,
      agents: () =>
        [...registry].map(([id, projectPath]) => ({
          id,
          name: id === 'harbor' ? 'Harbor' : 'Kestrel',
          projectPath,
        })),
      isSystemAgent: () => false,
      packageOf: async () => undefined,
    });
    record.setMark('harbor', 'marked', '/work/harbor');
    record.setMark('kestrel', 'marked', '/work/kestrel');
    registry.set('harbor', '/elsewhere/harbor');
  });
  afterEach(() => {
    setOwnerMadeWrites(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('holds it, and the card names each moved agent and the folder it is in now', async () => {
    const held = await owner
      .call('post', '/api/permissions/owner-made/moved', 'direct')
      .send({ marked: ['harbor', 'kestrel'] });
    expect(held.status).toBe(428);
    expect(record.isOwnerMade('harbor')).toBe(false);
    const card = await owner.call('get', `/api/step-up/${held.body.heldActionId}`, 'direct');
    expect(card.body.reason).toBe('Mark Harbor (now in /elsewhere/harbor) as made by you.');
    expect((await owner.confirm(held.body.heldActionId, 'direct')).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(record.isOwnerMade('harbor')).toBe(true);
  });
});
