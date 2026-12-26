/**
 * The "Allow all" route's answer when a member fails part-way (DOR-3583,
 * Security Nov 8, M2). Purpose: whatever happens mid-way, the person gets a
 * 200 that names every member, and each member that now runs has its own
 * Activity entry, written as it was allowed.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: (key: string) => (key === 'auth' ? { enabled: false } : {}) },
}));
vi.mock('../../env.js', () => ({ env: { DORKOS_PORT: 7777 } }));
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));

const outcome = vi.hoisted(() => ({
  results: [
    { id: 'social', name: 'Social', ok: true },
    { id: 'writer', name: 'Writer', ok: false, reason: 'DorkOS couldn’t turn it on.' },
    { id: 'board', name: 'Board', ok: true },
  ],
}));

// The service's own tests cover what it decides; here it reports a mixed
// answer, calling back for each member it allowed, the way the real one does.
vi.mock('../../services/extensions/groups/extension-approval-set.js', () => ({
  listApprovalSets: vi.fn(async () => []),
  checkExtensionSetApproval: vi.fn(async () => ({ ok: true, waiting: [] })),
  approveExtensionSet: vi.fn(
    async (
      _source: unknown,
      _request: unknown,
      onAllowed: (result: { id: string; name: string; ok: boolean }) => Promise<void>
    ) => {
      for (const result of outcome.results) if (result.ok) await onAllowed(result);
      return { ok: true, results: outcome.results, allAllowed: false };
    }
  ),
}));

import request from '@dorkos/test-utils/supertest';
import {
  approvalConfirmationRoutes,
  finishApprovalForTest,
} from './approval-confirmation-driver.js';
import { setTestOwner } from './test-owner.js';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { approveExtensionSet } from '../../services/extensions/groups/extension-approval-set.js';
import { NETWORK_ACTION_REFUSAL } from '../../services/core/auth/sessions/network-level.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';

const target = swappableServer();

/** `extensions.approve_set` on the capability mount (DOR-4978), over a manager with no records. */
const doors = (activity?: NonNullable<Parameters<typeof extensionDoorRoutes>[1]>['activity']) =>
  extensionDoorRoutes({ get: () => null } as never, activity ? { activity } : {});

const BODY = {
  plugin: 'marketing',
  members: [
    {
      id: 'social',
      version: '1.0.0',
      expectedDigest: 'digest',
      permissions: { runtime: 'subprocess', net: [], run: [], agents: false },
    },
  ],
  setHash: 'hash',
};

describe('POST /api/extensions/approve-set, part-way', () => {
  function mountDesk(emit: ReturnType<typeof vi.fn>, user?: { userId: string; sessionId: string }) {
    const routes = doors({ emit } as never);
    target.mount(
      honoGroupListener(
        [
          { path: '/', routes },
          { path: '/api/step-up', routes: approvalConfirmationRoutes('http://localhost:7777') },
        ],
        {
          before: async (c, next) => {
            if (user) c.set('user', { ...user, credential: 'cookie' });
            await next();
          },
        }
      )
    );
  }

  it('answers 200 at once at this computer while nobody has registered, one Activity entry per member allowed', async () => {
    const emit = vi.fn(async (_entry: { resourceId?: string }) => {});
    mountDesk(emit);

    const res = await request(target.server).post('/api/extensions/approve-set').send(BODY);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ results: outcome.results, allAllowed: false });
    expect(emit.mock.calls.map(([entry]) => entry.resourceId)).toEqual(['social', 'board']);
  });

  it('holds the set at this computer once an owner exists, then answers 200 with every member', async () => {
    const emit = vi.fn(async (_entry: { resourceId?: string }) => {});
    mountDesk(emit, { userId: 'owner', sessionId: 'desk' });
    setTestOwner('owner');
    try {
      const held = await request(target.server).post('/api/extensions/approve-set').send(BODY);

      expect(held.status).toBe(428);
      expect(emit).not.toHaveBeenCalled();
      const res = await finishApprovalForTest(target.server, held, 'http://localhost:7777');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ results: outcome.results, allAllowed: false });
      expect(emit.mock.calls.map(([entry]) => entry.resourceId)).toEqual(['social', 'board']);
    } finally {
      setTestOwner(null);
    }
  });
  it('tells a network "Allow all" of two to answer at the computer, applying nothing', async () => {
    vi.mocked(approveExtensionSet).mockClear();
    const routes = doors();
    target.mount(
      honoGroupListener(
        { path: '/', routes },
        {
          before: async (c, next) => {
            markIngress(c.env.incoming, 'lan');
            c.set('user', {
              userId: 'owner',
              credential: 'cookie',
              sessionId: 'phone',
              route: 'lan',
            });
            await next();
          },
        }
      )
    );
    const response = await request(target.server)
      .post('/api/extensions/approve-set')
      .set('Origin', 'http://localhost:7777')
      .send({ ...BODY, members: [BODY.members[0], { ...BODY.members[0], id: 'writer' }] });
    expect(response.status).toBe(403);
    expect(response.headers['content-type']).toBe('application/problem+json');
    expect(response.body).toMatchObject({
      code: 'not_from_network',
      // The mount's own sentence. On the full server the path's network list answers before it.
      detail: NETWORK_ACTION_REFUSAL,
    });
    expect(approveExtensionSet).not.toHaveBeenCalled();
  });

  it.each(['own-tunnel', 'managed'] as const)(
    'holds a one-member set from %s until the person confirms',
    async (via) => {
      vi.mocked(approveExtensionSet).mockClear();
      const routes = doors();
      target.mount(
        honoGroupListener(
          [
            { path: '/', routes },
            { path: '/api/step-up', routes: approvalConfirmationRoutes('http://localhost:7777') },
          ],
          {
            before: async (c, next) => {
              markIngress(c.env.incoming, via);
              c.set('user', {
                userId: 'owner',
                credential: 'cookie',
                sessionId: 'phone',
                route: 'tunnel',
              });
              await next();
            },
          }
        )
      );
      setTestOwner('owner');
      try {
        const held = await request(target.server)
          .post('/api/extensions/approve-set')
          .set('Origin', 'http://localhost:7777')
          .send(BODY);
        expect(held.status).toBe(428);
        expect(approveExtensionSet).not.toHaveBeenCalled();
        const res = await finishApprovalForTest(target.server, held, 'http://localhost:7777');
        expect(res.status).toBe(200);
        expect(approveExtensionSet).toHaveBeenCalledTimes(1);
      } finally {
        setTestOwner(null);
      }
    }
  );

  it('by id, refuses an agent and holds a person, as the path does', async () => {
    vi.mocked(approveExtensionSet).mockClear();
    mountDesk(vi.fn(), { userId: 'owner', sessionId: 'desk' });
    setTestOwner('owner');
    const byId = () =>
      request(target.server).post('/api/capabilities/extensions.approve_set/invoke');
    try {
      const agent = await byId().set('x-dorkos-agent', 'made-up-agent').send(BODY);
      expect(agent.status).toBe(403);
      expect(agent.body.code).toBe('person_only');
      expect((await byId().send(BODY)).status).toBe(428);
      expect(approveExtensionSet).not.toHaveBeenCalled();
    } finally {
      setTestOwner(null);
    }
  });

  it('refuses a remote multi-member batch before any member is applied', async () => {
    vi.mocked(approveExtensionSet).mockClear();
    const routes = doors();
    target.mount(
      honoGroupListener(
        { path: '/', routes },
        {
          before: async (c, next) => {
            markIngress(c.env.incoming, 'own-tunnel');
            c.set('user', {
              userId: 'owner',
              credential: 'cookie',
              sessionId: 'phone',
              route: 'tunnel',
            });
            await next();
          },
        }
      )
    );
    const response = await request(target.server)
      .post('/api/extensions/approve-set')
      .set('Origin', 'http://localhost:7777')
      .send({ ...BODY, members: [BODY.members[0], { ...BODY.members[0], id: 'writer' }] });
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'forbidden', detail: expect.any(String) });
    expect(approveExtensionSet).not.toHaveBeenCalled();
  });
});
