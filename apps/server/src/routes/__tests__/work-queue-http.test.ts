/**
 * A person's work queue doors, served by the capability mount on
 * `/api/agents/{agentId}/work-queue` and `/api/work-queues/stopped` (DOR-3462,
 * ADR 261123-170830): the same paths, bodies and statuses the hand routes had,
 * and every one refuses an agent.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { user } from '@dorkos/db';

import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { CapabilityDeps } from '../../services/core/capabilities/index.js';
import { readAuthDb } from '../../services/core/auth/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { workQueuePersonDomain } from '../../services/work-queue/work-queue-person-capabilities.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

type QueueDeps = NonNullable<CapabilityDeps['workQueuePersonDeps']>;

const QUEUE = { agentId: 'scout', enabled: true, target: 1, allStopped: false, hold: null };

const fixtureTarget = swappableServer();

// The `/api` chain's host guard and session gate read the real config: login off.
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-work-queue-http-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

let service: { [K in keyof QueueDeps['service']]: ReturnType<typeof vi.fn> };

/**
 * Serve the doors. `signedInAs` stands in for the session gate having resolved a
 * signed-in person (login on): the chain itself only sets one from a real session.
 */
function serve(signedInAs?: string) {
  const deps: QueueDeps = {
    service: service as unknown as QueueDeps['service'],
    agentExists: (id) => id === 'scout',
  };
  return fixtureTarget.mount(
    honoGroupListener(capabilityGroup(workQueuePersonDomain, { workQueuePersonDeps: deps }), {
      ...(signedInAs && {
        before: async (c, next) => {
          c.set('user', { userId: signedInAs, credential: 'cookie', sessionId: 's1' });
          await next();
        },
      }),
    })
  );
}

beforeEach(() => {
  service = {
    read: vi.fn(() => QUEUE),
    update: vi.fn(() => ({ ...QUEUE, enabled: false })),
    setAllStopped: vi.fn(),
  };
});

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'some-key', keyId: 'key-some-key', userId: 'user-program' }]);

describe('work queue doors', () => {
  it('refuses an agent on every door, before anything is read or changed', async () => {
    const server = serve();
    const calls = [
      request(server).get('/api/agents/scout/work-queue'),
      request(server).patch('/api/agents/scout/work-queue').send({ enabled: true }),
      request(server).put('/api/work-queues/stopped').send({ stopped: false }),
    ];
    for (const call of calls) {
      const res = await call.set('X-DorkOS-Agent', 'x');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('refuses a program: a call that sends an Authorization header is not a person', async () => {
    const res = await request(serve())
      .put('/api/work-queues/stopped')
      .set('Authorization', 'Bearer some-key')
      .send({ stopped: true });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(service.setAllStopped).not.toHaveBeenCalled();
  });

  it('refuses a signed-in person who is not the owner, on both path families', async () => {
    // In the keys' auth store: `owner` registered first, so the member directory makes it the Owner.
    const at = (ms: number) => ({ createdAt: new Date(ms), updatedAt: new Date(ms) });
    const accounts = readAuthDb()!;
    accounts
      .insert(user)
      .values([
        { id: 'owner', name: 'Owner', email: 'owner@example.test', ...at(1) },
        { id: 'guest', name: 'Guest', email: 'guest@example.test', ...at(2) },
      ])
      .run();
    onTestFinished(() => void accounts.delete(user).run());
    const guest = serve('guest');
    const read = await request(guest).get('/api/agents/scout/work-queue');
    expect(read.status).toBe(403);
    expect(read.body.code).toBe('owner_only');
    const stop = await request(guest).put('/api/work-queues/stopped').send({ stopped: true });
    expect(stop.status).toBe(403);
    expect(stop.body.code).toBe('owner_only');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();

    const owner = serve('owner');
    expect((await request(owner).get('/api/agents/scout/work-queue')).status).toBe(200);
    const stopped = await request(owner).put('/api/work-queues/stopped').send({ stopped: true });
    expect(stopped.status).toBe(200);
  });

  it('reads a queue, and answers 404 for an agent not on the team', async () => {
    const server = serve();
    const res = await request(server).get('/api/agents/scout/work-queue');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(QUEUE);
    expect(service.read).toHaveBeenCalledWith('scout');

    const missing = await request(server).get('/api/agents/nobody/work-queue');
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({
      code: 'not_found',
      detail: 'No agent on the team has that id.',
    });
  });

  it('changes a queue’s settings, and refuses a body that changes nothing', async () => {
    const server = serve();
    const res = await request(server)
      .patch('/api/agents/scout/work-queue')
      .send({ enabled: false });
    expect(res.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith('scout', { enabled: false });

    const empty = await request(server).patch('/api/agents/scout/work-queue').send({});
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe('invalid_request');
  });

  it('stops every queue and answers with the stop', async () => {
    const res = await request(serve()).put('/api/work-queues/stopped').send({ stopped: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stopped: true });
    expect(service.setAllStopped).toHaveBeenCalledWith(true);
  });
});
