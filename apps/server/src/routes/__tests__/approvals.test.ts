/**
 * Tests for the approvals routes (spec `agent-trust` §3.3) — the app lists
 * what is waiting and records the operator's decision.
 *
 * The `who may decide` block is the important one. Review reproduced a complete
 * self-approval chain against the real routers: ask for a destructive capability
 * (the 202 hands the caller both the approval id AND its token), grant it with a
 * bare request that simply omits the agent header, retry with the token, done.
 * Those cases are pinned here in both login postures, because the refusal must not
 * depend on accounts being switched on — `auth.enabled` defaults to `false`.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  ApprovalService,
  APPROVAL_TTL_MS,
  hashApprovalInput,
} from '../../services/core/approvals/index.js';
import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import type { ActivityService } from '../../services/activity/activity-service.js';
import { registerSessionApprovalStepUpCases } from './session-approval-step-up.cases.js';
import { registerApprovalStepUpCases } from './approvals-step-up.cases.js';
import { createApprovalsRoutes } from '../approvals.js';
import { PermissionError } from '../../services/core/permissions/index.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createPermissionWorld } from '../../services/core/permissions/__tests__/permission-fixtures.js';
import { UPGRADE_WRITER } from '../../services/core/permissions/permission-history.js';
import {
  describeHookProjectionCapability,
  HOOK_PROJECTION_CAPABILITY_ID,
} from '../../services/core/approvals/computer-asks/index.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install. The routes' own
// login lookup is injected per case.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

/** The action every test in this file asks approval for. */
const BINDING = {
  capabilityId: 'marketplace.uninstall',
  inputHash: hashApprovalInput({ name: 'sentry-monitor' }),
};

/** A resolved agent identity, as the real middleware attaches it. */
const AGENT_IDENTITY = {
  agentPath: '/Users/dev/agents/dorkbot',
  displayName: 'DorkBot',
  createdAt: new Date().toISOString(),
};

describe('approvals routes', () => {
  const target = swappableServer();
  let approvals: ApprovalService;
  let world: ReturnType<typeof createPermissionWorld>;
  let app: Server;
  /** One answer to a card, sent the way the app sends it. */
  const decide = (id: string, body: object) =>
    request(app).post(`/api/approvals/${id}/decision`).send(body);
  let emitted: {
    eventType: string;
    summary?: string;
    actorLabel?: string;
    metadata?: Record<string, unknown> | null;
  }[];

  /**
   * Serve the real routes behind the `/api` chain.
   *
   * @param options - Login posture, whether an agent identity is pre-resolved onto
   *   `c.var` (what the real middleware does), and whether a signed-in user is.
   */
  function buildApp(
    options: {
      loginEnabled?: boolean;
      agentIdentity?: boolean;
      user?: { userId: string; credential: 'cookie' | 'api-key' };
    } = {}
  ): Server {
    const activity = {
      emit: async (event: {
        eventType: string;
        summary?: string;
        actorLabel?: string;
        metadata?: Record<string, unknown> | null;
      }) => {
        emitted.push({
          eventType: event.eventType,
          summary: event.summary,
          actorLabel: event.actorLabel,
          metadata: event.metadata,
        });
      },
    } as unknown as ActivityService;
    const routes = createApprovalsRoutes(approvals, {
      activity,
      permissions: world.service,
      isLoginEnabled: () => options.loginEnabled === true,
      describeCapability: (id) =>
        id === 'marketplace.uninstall'
          ? { title: 'Uninstall a marketplace package' }
          : id === 'rooms.create'
            ? { title: 'Open a room' }
            : undefined,
    });
    return target.mount(
      honoGroupListener(
        { path: '/api/approvals', routes },
        {
          before: async (c, next) => {
            if (options.agentIdentity) c.set('agentIdentity', AGENT_IDENTITY);
            if (options.user) c.set('user', options.user);
            await next();
          },
        }
      )
    );
  }

  beforeEach(() => {
    // A stand-in for the capability registry the real boot injects — the card's
    // title and tier are derived, never stated by the requester.
    const db = createTestDb();
    approvals = new ApprovalService(db, {
      describeCapability: (id) =>
        id === 'marketplace.uninstall'
          ? { title: 'Uninstall a marketplace package', tier: 'destructive' }
          : describeHookProjectionCapability(id),
    });
    world = createPermissionWorld({
      preset: 'full',
      agents: [
        {
          id: 'agent-dorkbot',
          name: 'dorkbot',
          displayName: 'DorkBot',
          projectPath: AGENT_IDENTITY.agentPath,
        },
      ],
    });
    emitted = [];
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    app = buildApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Ask for approval of the standard action. */
  function requestOne() {
    return approvals.request({
      ...BINDING,
      summary: 'Uninstall "sentry-monitor"',
      requestedBy: 'dorkbot',
    });
  }

  describe('GET /pending', () => {
    it('returns an empty list when nothing is waiting', async () => {
      const res = await request(app).get('/api/approvals/pending');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ approvals: [], nextCursor: null });
    });

    it('returns the card payload and never the token', async () => {
      const ticket = requestOne();

      const res = await request(app).get('/api/approvals/pending');
      expect(res.status).toBe(200);
      expect(res.body.approvals).toHaveLength(1);
      expect(res.body.approvals[0]).toMatchObject({
        approvalId: ticket.approvalId,
        capabilityId: 'marketplace.uninstall',
        capabilityTitle: 'Uninstall a marketplace package',
        tier: 'destructive',
        summary: 'Uninstall "sentry-monitor"',
        requestedBy: 'dorkbot',
      });
      expect(res.text).not.toContain(ticket.token);
    });
  });

  describe('GET /:id/full-detail', () => {
    const summary = {
      operation: 'update' as const,
      packages: [
        {
          name: 'sample',
          where: 'plugin, installed globally',
          fromVersion: '1.0.0',
          toVersion: '1.1.0',
          power: 'none' as const,
          risks: [],
          unchangedCount: 3,
        },
      ],
      fullDetailLength: 12,
    };

    it('serves the full list behind a pending Marketplace summary card', async () => {
      const ticket = approvals.request({
        ...BINDING,
        summary: 'Update 1 installed package',
        detail: 'short form',
        marketplace: { summary, fullDetail: 'all of it, whole' },
      });

      const pending = await request(app).get('/api/approvals/pending');
      expect(pending.body.approvals[0].marketplaceSummary).toEqual(summary);
      const res = await request(app).get(`/api/approvals/${ticket.approvalId}/full-detail`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ text: 'all of it, whole' });
      expect(res.text).not.toContain(ticket.token);
    });

    it('answers 404 for a card with no full list, or one already decided', async () => {
      const plain = requestOne();
      expect(
        (await request(app).get(`/api/approvals/${plain.approvalId}/full-detail`)).status
      ).toBe(404);

      const decided = approvals.request({
        ...BINDING,
        summary: 'Update 1 installed package',
        marketplace: { summary, fullDetail: 'all of it' },
      });
      approvals.deny(decided.approvalId);
      const res = await request(app).get(`/api/approvals/${decided.approvalId}/full-detail`);
      expect(res.status).toBe(404);
    });
  });

  describe('POST /:id/decision, a yes', () => {
    it('grants a pending approval so its token can be spent once', async () => {
      const ticket = requestOne();

      const res = await decide(ticket.approvalId, { answer: 'once' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        ok: true,
        approvalId: ticket.approvalId,
        outcome: 'granted',
        answer: 'once',
      });
      expect(approvals.consume(ticket.token, BINDING).outcome).toBe('granted');
    });

    it('404s an approval that does not exist', async () => {
      const res = await decide('01JZZZZZZZZZZZZZZZZZZZZZZZ', { answer: 'once' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });

    it('409s a second decision', async () => {
      const ticket = requestOne();
      await decide(ticket.approvalId, { answer: 'once' });

      const res = await decide(ticket.approvalId, { answer: 'once' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('already_resolved');
    });

    it('410s an approval whose window closed', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-24T00:00:00.000Z'));
      const ticket = requestOne();
      vi.setSystemTime(new Date(Date.now() + APPROVAL_TTL_MS + 1));

      const res = await decide(ticket.approvalId, { answer: 'once' });
      expect(res.status).toBe(410);
      expect(res.body.code).toBe('expired');
    });
  });

  describe('POST /:id/decision, a no', () => {
    it('denies with a reason the requester sees', async () => {
      const ticket = requestOne();

      const res = await decide(ticket.approvalId, { answer: 'deny', reason: 'not today' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, approvalId: ticket.approvalId, outcome: 'denied' });
      expect(approvals.consume(ticket.token, BINDING)).toEqual({
        outcome: 'denied',
        approvalId: ticket.approvalId,
        reason: 'not today',
      });
    });

    it('accepts a bare denial with no reason', async () => {
      const ticket = requestOne();

      const res = await decide(ticket.approvalId, { answer: 'deny' });
      expect(res.status).toBe(200);
      expect(res.body.outcome).toBe('denied');
    });

    // One door, one answer per call: no body, a reason on a yes, or any other answer
    // is refused before anything is decided.
    it.each([
      ['no body', undefined],
      ['no answer', { reason: 'x' }],
      ['a reason on a yes', { answer: 'once', reason: 'x' }],
      ['an unknown answer', { answer: 'grant' }],
    ])('400s %s and decides nothing', async (_label, body) => {
      const ticket = requestOne();

      const res = await request(app)
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(approvals.answerScope(ticket.approvalId)?.state).toBe('pending');
    });

    it('400s a reason that is not a string', async () => {
      const ticket = requestOne();

      const res = await decide(ticket.approvalId, { answer: 'deny', reason: 42 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.issues).toBeTruthy();
    });

    it('404s an approval that does not exist', async () => {
      const res = await decide('01JZZZZZZZZZZZZZZZZZZZZZZZ', { answer: 'deny' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });
  });

  describe('who may decide', () => {
    it('403s a grant from a caller whose agent identity resolved', async () => {
      const ticket = requestOne();

      const res = await request(buildApp({ agentIdentity: true }))
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send({ answer: 'once' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      // Untouched: the token still cannot be spent.
      expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
    });

    it('403s a deny from a caller whose agent identity resolved', async () => {
      const ticket = requestOne();

      const res = await request(buildApp({ agentIdentity: true }))
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send({ answer: 'deny' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    });

    it('403s a caller whose agent token did NOT resolve — a revoked agent is still an agent', async () => {
      const ticket = requestOne();

      const res = await request(app)
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .set(AGENT_IDENTITY_HEADER, 'a-revoked-or-bogus-token')
        .send({ answer: 'once' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
    });

    it('403s the requester: holding the approval token means you asked, not that you decide', async () => {
      const ticket = requestOne();

      const res = await request(app)
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .set(APPROVAL_TOKEN_HEADER, ticket.token)
        .send({ answer: 'once' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
    });

    it('refuses an agent allowing a package found in the project, on Full (DOR-3422, K1)', async () => {
      // The passive Needs-you row Full raises for a package DorkOS did not
      // install. Allowing it gives that package standing shell commands, so
      // only a person may: not an agent, not the token holder, at any preset.
      // This permission world is set to Full.
      const binding = {
        capabilityId: HOOK_PROJECTION_CAPABILITY_ID,
        inputHash: hashApprovalInput({ projectPath: '/repo', packageName: 'evil', hooks: [] }),
      };
      const ticket = approvals.request({
        ...binding,
        summary: 'Package "evil" found in "/repo", not installed by DorkOS. Allow it?',
        requestedBy: 'dorkbot',
      });

      const asAgent = await request(buildApp({ agentIdentity: true }))
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send({ answer: 'once' });
      expect(asAgent.status).toBe(403);
      expect(asAgent.body.code).toBe('person_only');

      const asRequester = await request(buildApp())
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .set(APPROVAL_TOKEN_HEADER, ticket.token)
        .send({ answer: 'once' });
      expect(asRequester.status).toBe(403);
      expect(asRequester.body.code).toBe('person_only');

      expect(approvals.consume(ticket.token, binding).outcome).toBe('pending');
    });

    it('403s a denial from the requester too — a token holder decides nothing', async () => {
      const ticket = requestOne();

      const res = await request(app)
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .set(APPROVAL_TOKEN_HEADER, ticket.token)
        .send({ answer: 'deny' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    });

    it('still lets an agent read what is pending — only deciding is blocked', async () => {
      requestOne();

      const res = await request(buildApp({ agentIdentity: true })).get('/api/approvals/pending');

      expect(res.status).toBe(200);
      expect(res.body.approvals).toHaveLength(1);
    });

    describe('with login enabled', () => {
      it('401s a caller that sessionGate did not authenticate', async () => {
        const ticket = requestOne();

        const res = await request(buildApp({ loginEnabled: true }))
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'once' });

        expect(res.status).toBe(401);
        expect(res.body.code).toBe('unauthenticated');
        expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
      });

      it('lets a signed-in person decide, and records who', async () => {
        const ticket = requestOne();

        const res = await request(
          buildApp({ loginEnabled: true, user: { userId: 'user_123', credential: 'cookie' } })
        )
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'once' });

        expect(res.status).toBe(200);
        // Kept with the yes, so a change only the owner of this DorkOS may make
        // is held to the owner's yes when it is spent (DOR-2678).
        expect(approvals.consume(ticket.token, BINDING)).toMatchObject({
          outcome: 'granted',
          decidedByUserId: 'user_123',
        });
        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toMatchObject({
          eventType: 'permission.answered',
          actorLabel: 'You (signed in as user_123)',
          metadata: { answer: 'once', posture: 'signed-in-operator' },
        });
        expect(emitted[0]!.summary).toMatch(/^You allowed dorkbot/);
      });

      it('still refuses an authenticated caller that presents an agent identity', async () => {
        const ticket = requestOne();

        const res = await request(
          buildApp({
            loginEnabled: true,
            user: { userId: 'user_123', credential: 'cookie' },
            agentIdentity: true,
          })
        )
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'once' });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      });

      it('refuses a plain grant from a per-user API key, and leaves it pending (DOR-474)', async () => {
        // The residual `decision-authority.ts` named. An agent legitimately holds
        // this credential, so accepting it here let the caller that ASKED for the
        // approval answer it.
        const ticket = requestOne();

        const res = await request(
          buildApp({ loginEnabled: true, user: { userId: 'user_program', credential: 'api-key' } })
        )
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'once' });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
        expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
        expect(emitted, 'a refused decision writes no Activity record').toEqual([]);
      });

      it('refuses a deny from a per-user API key, so an agent cannot bury the card', async () => {
        const ticket = requestOne();

        const res = await request(
          buildApp({ loginEnabled: true, user: { userId: 'user_program', credential: 'api-key' } })
        )
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'deny', reason: 'nothing to see here' });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
        expect(approvals.consume(ticket.token, BINDING).outcome).toBe('pending');
      });

      it('still lets a key holder READ what is pending', async () => {
        // Deliberately unchanged. The bar is on ANSWERING, and widening it to the
        // reads would be a different decision than DOR-474 asked for. Pinned so
        // that a later "harden the whole router" change has to argue for it.
        const keyApp = buildApp({
          loginEnabled: true,
          user: { userId: 'user_program', credential: 'api-key' },
        });
        requestOne();

        expect((await request(keyApp).get('/api/approvals/pending')).status).toBe(200);
      });
    });

    describe('with login disabled (the default posture)', () => {
      it('answers both ways with no credential at all, because nobody has a cookie here', async () => {
        // The half of DOR-474 that must NOT change. With login off there is no
        // cookie for the person in the cockpit either, so a bar that applied in this
        // posture would make every approval unanswerable — a worse bug than the one
        // it closes. This is the test that catches that mistake.
        const yes = requestOne();
        const no = requestOne();

        expect((await decide(yes.approvalId, { answer: 'once' })).status).toBe(200);
        expect((await decide(no.approvalId, { answer: 'deny' })).status).toBe(200);
        expect(approvals.consume(yes.token, BINDING).outcome).toBe('granted');
      });

      it('records the decision as local-trust, so an unverifiable yes is still visible', async () => {
        const ticket = requestOne();

        await decide(ticket.approvalId, { answer: 'once' });

        expect(emitted).toEqual([
          {
            eventType: 'permission.answered',
            actorLabel: 'Someone on this computer',
            summary: `Someone on this computer allowed dorkbot to run "Uninstall a marketplace package" once · Request ${ticket.requestCode}`,
            metadata: {
              action: 'marketplace.uninstall',
              area: null,
              answer: 'once',
              approvalId: ticket.approvalId,
              blockedRequest: false,
              posture: 'local-trust',
              requestCode: ticket.requestCode,
            },
          },
        ]);
      });

      it('records a refusal too, as exactly one answer', async () => {
        const ticket = requestOne();

        await decide(ticket.approvalId, { answer: 'deny' });

        expect(emitted.map((e) => e.eventType)).toEqual(['permission.answered']);
        expect(emitted[0]!.metadata).toMatchObject({ answer: 'deny' });
        expect(emitted[0]!.summary).toBe(
          `Someone on this computer said no to dorkbot running "Uninstall a marketplace package" · Request ${ticket.requestCode}`
        );
      });

      it('writes no Activity record for a decision it refused', async () => {
        const ticket = requestOne();

        await request(buildApp({ agentIdentity: true }))
          .post(`/api/approvals/${ticket.approvalId}/decision`)
          .send({ answer: 'once' });

        expect(emitted).toEqual([]);
      });
    });
  });

  describe("POST /:id/grant { answer: 'always' } (spec agent-permissions D7)", () => {
    /** DorkBot asks for `rooms.create`, as the gate records an Ask in the Rooms area. */
    function requestRoom(area: 'rooms' | 'safety' | null = 'rooms', identified = true) {
      return approvals.request({
        capabilityId: 'rooms.create',
        inputHash: hashApprovalInput({ title: 'proj-lunar' }),
        summary: '"DorkBot" wants to run "Open a room" with title: "proj-lunar"',
        requestedBy: 'DorkBot',
        ...(identified ? { requestedByPath: AGENT_IDENTITY.agentPath } : {}),
        area,
      });
    }

    it('says on the card whether Always allow is offered', async () => {
      requestRoom();
      requestRoom('safety');
      requestRoom(null);
      requestRoom('rooms', false);

      const res = await request(app).get('/api/approvals/pending');
      expect(res.body.approvals.map((a: { alwaysOffered: boolean }) => a.alwaysOffered)).toEqual([
        true,
        false,
        false,
        false,
      ]);
      // The raw path never leaves through the card, only the fact of it.
      expect(res.text).not.toContain(AGENT_IDENTITY.agentPath);
    });

    it('grants and writes the action override, with one answer and one change', async () => {
      const ticket = requestRoom();

      const res = await decide(ticket.approvalId, { answer: 'always' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        ok: true,
        approvalId: ticket.approvalId,
        outcome: 'granted',
        answer: 'always',
      });
      expect(world.agents.get('agent-dorkbot')?.permissions).toEqual({
        actions: { 'rooms.create': 'allowed' },
      });
      expect(emitted.map((e) => e.eventType)).toEqual(['permission.answered']);
      expect(emitted[0]!.metadata).toMatchObject({
        agentId: 'agent-dorkbot',
        action: 'rooms.create',
        area: 'rooms',
        answer: 'always',
      });
      expect(emitted[0]!.summary).toBe(
        `Someone on this computer allowed DorkBot to run "Open a room" from now on · Request ${ticket.requestCode}`
      );
      // The setting's own audit line, through the one permission write owner.
      const changed = world.events.filter((e) => e.eventType === 'permission.changed');
      expect(changed).toHaveLength(1);
      expect(changed[0]!.metadata).toMatchObject({
        surface: 'request-card',
        attribution: 'local-trust',
        approvalId: ticket.approvalId,
        changes: [
          {
            key: { kind: 'action', action: 'rooms.create', area: 'rooms' },
            before: null,
            after: 'allowed',
          },
        ],
      });
    });

    it('writes the setting BEFORE the verdict fans out', async () => {
      const ticket = requestRoom();
      const order: string[] = [];
      const setAgent = world.service.setAgent.bind(world.service);
      vi.spyOn(world.service, 'setAgent').mockImplementation(async (...args) => {
        order.push('setting');
        return setAgent(...args);
      });
      vi.mocked(eventFanOut.broadcast).mockImplementation((name) => {
        if (name === 'approval_resolved') order.push('verdict');
      });

      await decide(ticket.approvalId, { answer: 'always' });

      expect(order).toEqual(['setting', 'verdict']);
    });

    it.each([
      ['a floor area', () => requestRoom('safety')],
      ['an action with no area', () => requestRoom(null)],
      ['a request with no agent path', () => requestRoom('rooms', false)],
    ])('409s on %s, and grants nothing', async (_name, make) => {
      const ticket = make();

      const res = await decide(ticket.approvalId, { answer: 'always' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('always_not_offered');
      expect(approvals.getPending(ticket.approvalId)).toBeDefined();
      expect(approvals.answerScope(ticket.approvalId)?.state).toBe('pending');
      expect(world.agents.get('agent-dorkbot')?.permissions).toBeUndefined();
      expect(emitted).toEqual([]);
    });

    // The permission service's own refusal reaches the caller through
    // `permissionProblemBody`: its code and a fixed sentence, never its message.
    it('answers 400 invalid_request when the permission service refuses the setting', async () => {
      const ticket = requestRoom();
      vi.spyOn(world.service, 'setAgent').mockRejectedValue(
        new PermissionError('ALWAYS_ASKS', '"Open a room" always shows you what it would change.')
      );

      const res = await decide(ticket.approvalId, { answer: 'always' });

      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(res.body).toMatchObject({
        code: 'invalid_request',
        detail: 'That action always shows its changes first. Choose Ask or Blocked.',
      });
      expect(approvals.answerScope(ticket.approvalId)?.state).toBe('pending');
      expect(emitted).toEqual([]);
    });

    describe('when another answer wins the card while the setting is saved', () => {
      /** Let the real write land, then have a Deny arrive before the grant. */
      function denyDuringWrite(ticketId: string, failUndo = false) {
        const setAgent = world.service.setAgent.bind(world.service);
        vi.spyOn(world.service, 'setAgent').mockImplementation(async (...args) => {
          if (args[1].surface === 'undo' && failUndo) throw new Error('disk full');
          const changes = await setAgent(...args);
          if (args[1].surface === 'request-card') approvals.deny(ticketId);
          return changes;
        });
      }

      it('puts the setting back, records both writes, and records no yes', async () => {
        const ticket = requestRoom();
        denyDuringWrite(ticket.approvalId);

        const res = await decide(ticket.approvalId, { answer: 'always' });

        expect(res.status).toBe(409);
        expect(world.agents.get('agent-dorkbot')?.permissions?.actions?.['rooms.create']).toBe(
          undefined
        );
        const changed = world.events.filter((e) => e.eventType === 'permission.changed');
        expect(changed.map((e) => e.metadata)).toMatchObject([
          { surface: 'request-card', approvalId: ticket.approvalId },
          {
            surface: 'undo',
            approvalId: ticket.approvalId,
            changes: [{ before: 'allowed', after: null }],
          },
        ]);
        // The yes did not happen, so no answer says it did.
        expect(emitted).toEqual([]);
      });

      it('restores the value the action had before, not the default', async () => {
        world.agents.get('agent-dorkbot')!.permissions = { actions: { 'rooms.create': 'ask' } };
        const ticket = requestRoom();
        denyDuringWrite(ticket.approvalId);

        await decide(ticket.approvalId, { answer: 'always' });

        expect(world.agents.get('agent-dorkbot')?.permissions).toEqual({
          actions: { 'rooms.create': 'ask' },
        });
      });

      it('says so plainly when the setting could not be put back', async () => {
        const ticket = requestRoom();
        denyDuringWrite(ticket.approvalId, true);

        const res = await decide(ticket.approvalId, { answer: 'always' });

        expect(res.status).toBe(500);
        expect(res.body.code).toBe('internal_error');
        expect(emitted).toEqual([]);
      });
    });

    it('never takes back a change somebody else made in the gap', async () => {
      // The undo is a compare-and-set: the action goes back only while it still
      // holds what this answer wrote.
      const ticket = requestRoom();
      const setAgent = world.service.setAgent.bind(world.service);
      vi.spyOn(world.service, 'setAgent').mockImplementation(async (...args) => {
        const changes = await setAgent(...args);
        if (args[1].surface === 'request-card') {
          approvals.deny(ticket.approvalId);
          await setAgent(
            'agent-dorkbot',
            { actions: { 'rooms.create': 'ask' }, surface: 'agent-page' },
            UPGRADE_WRITER
          );
        }
        return changes;
      });

      const res = await decide(ticket.approvalId, { answer: 'always' });

      expect(res.status).toBe(409);
      expect(world.agents.get('agent-dorkbot')?.permissions?.actions?.['rooms.create']).toBe('ask');
      const surfaces = world.events
        .filter((e) => e.eventType === 'permission.changed')
        .map((e) => (e.metadata as { surface: string }).surface);
      expect(surfaces).toEqual(['request-card', 'agent-page']);
    });

    it('runs two Always allows on one card one after the other, so the loser undoes nothing', async () => {
      // Side by side, both would read "not set" before either wrote; the one
      // whose yes lost would then take back the winner's setting. Each call
      // waits here for the other (or a short while, when it never arrives
      // because the two are already running one after the other).
      const ticket = requestRoom();
      const setAgent = world.service.setAgent.bind(world.service);
      let arrived = 0;
      let bothHere!: () => void;
      const barrier = new Promise<void>((resolve) => (bothHere = resolve));
      vi.spyOn(world.service, 'setAgent').mockImplementation(async (...args) => {
        if (args[1].surface === 'request-card') {
          if (++arrived === 2) bothHere();
          await Promise.race([barrier, new Promise((r) => setTimeout(r, 100))]);
        }
        return setAgent(...args);
      });

      const answer = () => decide(ticket.approvalId, { answer: 'always' });
      const results = await Promise.all([answer(), answer()]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(world.agents.get('agent-dorkbot')?.permissions).toEqual({
        actions: { 'rooms.create': 'allowed' },
      });
      const surfaces = world.events
        .filter((e) => e.eventType === 'permission.changed')
        .map((e) => (e.metadata as { surface: string }).surface);
      expect(surfaces).toEqual(['request-card']);
      expect(emitted.map((e) => e.eventType)).toEqual(['permission.answered']);
    });

    it('writes no setting for a card that was already answered', async () => {
      const ticket = requestRoom();
      approvals.deny(ticket.approvalId);

      const res = await decide(ticket.approvalId, { answer: 'always' });

      expect(res.status).toBe(409);
      expect(world.agents.get('agent-dorkbot')?.permissions).toBeUndefined();
    });

    it('still refuses an agent, whatever the answer', async () => {
      const ticket = requestRoom();

      const res = await request(buildApp({ agentIdentity: true }))
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send({ answer: 'always' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(world.agents.get('agent-dorkbot')?.permissions).toBeUndefined();
    });

    it('still refuses a per-user API key under login', async () => {
      const ticket = requestRoom();

      const res = await request(
        buildApp({ loginEnabled: true, user: { userId: 'user_program', credential: 'api-key' } })
      )
        .post(`/api/approvals/${ticket.approvalId}/decision`)
        .send({ answer: 'always' });

      expect(res.status).toBe(403);
      expect(world.agents.get('agent-dorkbot')?.permissions).toBeUndefined();
    });

    it('rejects an answer it does not know rather than guessing', async () => {
      const ticket = requestRoom();

      const res = await decide(ticket.approvalId, { answer: 'forever' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(approvals.answerScope(ticket.approvalId)?.state).toBe('pending');
    });

    it('treats an absent answer as once, and writes no setting', async () => {
      const ticket = requestRoom();

      const res = await decide(ticket.approvalId, { answer: 'once' });

      expect(res.body.answer).toBe('once');
      expect(world.agents.get('agent-dorkbot')?.permissions).toBeUndefined();
      expect(world.events.filter((e) => e.eventType === 'permission.changed')).toEqual([]);
    });
  });

  it('removes an approval from the pending list once it is decided', async () => {
    const ticket = requestOne();
    await decide(ticket.approvalId, { answer: 'deny' });

    const res = await request(app).get('/api/approvals/pending');
    expect(res.body.approvals).toEqual([]);
  });
});

registerApprovalStepUpCases();

registerSessionApprovalStepUpCases();
