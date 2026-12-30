/** @vitest-environment node */
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { CommunityConnectionDescriptor } from '@dorkos/shared/community-connections';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
  const ref = 'remote_owner_a' as CommunityRef;
  const full = { read: true, post: true, enrollAgent: true, stream: true };
  const adapter = {
    getStanding: vi.fn(async () => ({
      mutedUntil: null,
      slowModeSeconds: 30,
      rules: { text: 'Be kind.', version: 3, acceptedVersion: 2 },
    })),
    acceptRules: vi.fn(async (version: number) => ({
      text: 'Be kind.',
      version,
      acceptedVersion: version,
    })),
    setDisplayName: vi.fn(async (displayName: string) => ({
      community: ref,
      memberId: 'human-a',
      kind: 'human' as const,
      displayName,
      handle: 'ada',
      role: 'member',
      ownerMemberId: null,
      joinedAt: '2026-10-01T00:00:00.000Z',
    })),
    reportEntry: vi.fn(async () => undefined),
    reportMember: vi.fn(async () => undefined),
    postEntry: vi.fn(),
  };
  return {
    ref,
    full,
    effective: full as typeof full,
    lifecycle: 'active' as 'active' | 'archived',
    spacesOn: true,
    adapter,
  };
});

// The owner, or no one for an agent, as the real ladder answers.
vi.mock('../room-caller.js', () => ({
  resolveCaller: (facts: { headers: Record<string, unknown> }) => {
    if (facts.headers['x-dorkos-agent'] !== undefined) throw new Error('not the owner');
    return { id: 'owner-a' };
  },
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'spaces' ? { enabled: fixture.spacesOn } : undefined),
  },
}));
vi.mock('../../services/rooms/index.js', () => ({
  getRoomService: () => ({ authorRegistry: { isOwner: () => true } }),
}));
vi.mock('../../services/communities/remote/state.js', () => ({
  getOfficialSpace: () => ({ origin: () => null }),
  getRemoteCommunityAdapter: () => fixture.adapter,
  getRemotePairingService: () => ({
    status: async (): Promise<CommunityConnectionDescriptor> => ({
      ref: fixture.ref,
      remoteCommunityId: 'community-a',
      label: 'Community A',
      pinnedOrigin: 'https://community.example',
      connectedHumanMemberId: 'human-a',
      status: 'connected',
      expiresAt: null,
      access: {
        state: 'verified',
        effective: fixture.effective,
        lastKnown: {
          lifecycle: fixture.lifecycle,
          capabilities: fixture.effective,
          verifiedAt: '2026-10-01T00:00:00.000Z',
        },
      },
      attention: null,
    }),
  }),
}));

import { auditEvents } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { spacesDomain } from '../../services/communities/doors/spaces-domain.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { SPACE_IDS } from './mounted-ids/spaces.js';
import { remoteCommunityGroups } from './remote-community-groups.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { PinnedHttpError } from '../../services/communities/remote/pinned-origin.js';

const db = createTestDb();
const activity = new ActivityService(db);
const registry = composeRegistry(
  [spacesDomain],
  { logger: noopLogger },
  createCapabilityAttributionObserver(activity)
);
const server = listeningServer(
  honoGroupListener([
    ...remoteCommunityGroups(),
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ])
);
const base = `/api/communities/${fixture.ref}`;

describe('a person’s own conduct in a space, through this computer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.effective = fixture.full;
    fixture.lifecycle = 'active';
    fixture.spacesOn = true;
  });

  it('reads the person’s standing in one channel', async () => {
    const response = await request(server).get(`${base}/rooms/room-a/standing`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      community: fixture.ref,
      roomId: 'room-a',
      mutedUntil: null,
      slowModeSeconds: 30,
      rules: { text: 'Be kind.', version: 3, acceptedVersion: 2 },
    });
    expect(fixture.adapter.getStanding).toHaveBeenCalledWith('room-a');
  });

  it('accepts the rules in the version read, renames, and reports for the person', async () => {
    const accepted = await request(server).put(`${base}/rules/acceptance`).send({ version: 3 });
    expect(accepted.status).toBe(200);
    expect(accepted.body.rules).toEqual({ text: 'Be kind.', version: 3, acceptedVersion: 3 });
    expect(fixture.adapter.acceptRules).toHaveBeenCalledWith(3);

    const renamed = await request(server)
      .put(`${base}/me/display-name`)
      .send({ displayName: '  Ada L  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toEqual({ community: fixture.ref, displayName: 'Ada L' });

    const reported = await request(server)
      .post(`${base}/rooms/room-a/entries/entry-a/reports`)
      .send({ reason: 'harassment', note: 'Third time today' });
    expect(reported.status).toBe(204);
    expect(reported.text).toBe('');
    expect(fixture.adapter.reportEntry).toHaveBeenCalledWith('room-a', 'entry-a', {
      reason: 'harassment',
      note: 'Third time today',
    });

    const person = await request(server)
      .post(`${base}/members/member-b/reports`)
      .send({ reason: 'other', note: 'Rude name' });
    expect(person.status).toBe(204);
    expect(person.text).toBe('');
    expect(fixture.adapter.reportMember).toHaveBeenCalledWith('member-b', {
      reason: 'other',
      note: 'Rude name',
    });
  });

  it('refuses an agent on this computer every one of a person’s own acts', async () => {
    for (const response of [
      await request(server)
        .put(`${base}/rules/acceptance`)
        .set('x-dorkos-agent', 'agent-token')
        .send({ version: 3 }),
      await request(server)
        .put(`${base}/me/display-name`)
        .set('x-dorkos-agent', 'agent-token')
        .send({ displayName: 'Agent' }),
      await request(server)
        .post(`${base}/rooms/room-a/entries/entry-a/reports`)
        .set('x-dorkos-agent', 'agent-token')
        .send({ reason: 'spam' }),
      await request(server)
        .post(`${base}/members/member-b/reports`)
        .set('x-dorkos-agent', 'agent-token')
        .send({ reason: 'spam' }),
      await request(server)
        .get(`${base}/rooms/room-a/standing`)
        .set('x-dorkos-agent', 'agent-token'),
      // An approval token marks a caller acting under someone else's say-so, never the person.
      await request(server)
        .put(`${base}/rules/acceptance`)
        .set('x-dorkos-approval', 'token')
        .send({ version: 3 }),
    ]) {
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('person_only');
    }
    expect(fixture.adapter.getStanding).not.toHaveBeenCalled();
    expect(fixture.adapter.acceptRules).not.toHaveBeenCalled();
    expect(fixture.adapter.setDisplayName).not.toHaveBeenCalled();
    expect(fixture.adapter.reportEntry).not.toHaveBeenCalled();
    expect(fixture.adapter.reportMember).not.toHaveBeenCalled();
  });

  it('refuses a malformed request before it reaches the space', async () => {
    expect(
      (await request(server).put(`${base}/rules/acceptance`).send({ version: 0 })).status
    ).toBe(400);
    expect(
      (await request(server).put(`${base}/me/display-name`).send({ displayName: 'a\u0007b' }))
        .status
    ).toBe(400);
    expect(
      (
        await request(server)
          .post(`${base}/rooms/room-a/entries/entry-a/reports`)
          .send({ reason: 'rude', note: 'x' })
      ).status
    ).toBe(400);
    expect(
      (
        await request(server)
          .post(`${base}/rooms/room-a/entries/entry-a/reports`)
          .send({ reason: 'spam', note: 'x'.repeat(1_001) })
      ).status
    ).toBe(400);
    expect(
      (await request(server).post(`${base}/members/member-b/reports`).send({ reason: 'rude' }))
        .status
    ).toBe(400);
    expect(fixture.adapter.reportEntry).not.toHaveBeenCalled();
    expect(fixture.adapter.reportMember).not.toHaveBeenCalled();
  });

  it('needs a connection that may post for every change, and only reading for standing', async () => {
    fixture.effective = { read: true, post: false, enrollAgent: false, stream: true };
    expect((await request(server).get(`${base}/rooms/room-a/standing`)).status).toBe(200);
    const refused = await request(server).put(`${base}/rules/acceptance`).send({ version: 3 });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('forbidden');
    expect(fixture.adapter.acceptRules).not.toHaveBeenCalled();
  });

  // Purpose: fails if this computer refuses accepting the rules on a space its host holds (it
  // reads as archived, so the connection cannot post) before the space can allow it (DOR-2836),
  // or if that opening lets any other change through.
  it('lets the person accept the rules of a held space, and nothing else', async () => {
    fixture.effective = { read: true, post: false, enrollAgent: false, stream: false };
    fixture.lifecycle = 'archived';
    const accepted = await request(server).put(`${base}/rules/acceptance`).send({ version: 3 });
    expect(accepted.status).toBe(200);
    expect(fixture.adapter.acceptRules).toHaveBeenCalledWith(3);
    const renamed = await request(server)
      .put(`${base}/me/display-name`)
      .send({ displayName: 'Held Name' });
    expect(renamed.status).toBe(403);
    expect(fixture.adapter.setDisplayName).not.toHaveBeenCalled();
  });

  it('says what a space’s conflict means for each act', async () => {
    fixture.adapter.setDisplayName.mockRejectedValueOnce(
      new PinnedHttpError(409, 'STATE_CONFLICT')
    );
    const taken = await request(server)
      .put(`${base}/me/display-name`)
      .send({ displayName: 'Olive Owner' });
    expect(taken.status).toBe(409);
    expect(taken.body.detail).toBe('That name is taken in this space. Try another.');
    expect(taken.body.code).toBe('space_name_taken');

    fixture.adapter.acceptRules.mockRejectedValueOnce(new PinnedHttpError(409, 'STATE_CONFLICT'));
    const stale = await request(server).put(`${base}/rules/acceptance`).send({ version: 2 });
    expect(stale.status).toBe(412);
    expect(stale.body.detail).toBe('The rules changed. Read them again first.');

    fixture.adapter.reportEntry.mockRejectedValueOnce(new PinnedHttpError(409, 'STATE_CONFLICT'));
    const own = await request(server)
      .post(`${base}/rooms/room-a/entries/entry-a/reports`)
      .send({ reason: 'spam' });
    expect(own.body.detail).toBe('You can’t report this message.');
    expect(own.body.code).toBe('report_not_allowed');

    fixture.adapter.reportMember.mockRejectedValueOnce(new PinnedHttpError(409, 'STATE_CONFLICT'));
    const self = await request(server)
      .post(`${base}/members/human-a/reports`)
      .send({ reason: 'spam' });
    expect(self.body.detail).toBe('You can’t report this person.');
    expect(self.body.code).toBe('report_not_allowed');
  });

  it('names each hold on a refused post, with slow mode’s wait as Retry-After', async () => {
    const post = () =>
      request(server)
        .post(`${base}/rooms/room-a/entries`)
        .send({ text: 'hello', idempotencyKey: 'key-a' });

    fixture.adapter.postEntry.mockRejectedValueOnce(
      new PinnedHttpError(429, 'COMMUNITY_SLOW_MODE', 12)
    );
    const slow = await post();
    expect(slow.status).toBe(429);
    expect(slow.body.code).toBe('space_slow_mode');
    expect(slow.headers['retry-after']).toBe('12');

    fixture.adapter.postEntry.mockRejectedValueOnce(new PinnedHttpError(403, 'COMMUNITY_MUTED'));
    const muted = await post();
    expect(muted.body).toMatchObject({
      code: 'space_muted',
      detail: 'You’re muted in this space for now.',
    });
    expect(muted.headers['retry-after']).toBeUndefined();

    fixture.adapter.postEntry.mockRejectedValueOnce(
      new PinnedHttpError(403, 'COMMUNITY_RULES_NOT_ACCEPTED')
    );
    expect((await post()).body.code).toBe('space_rules_not_accepted');
  });
});

describe('the same acts asked for by capability id', () => {
  const { ref } = fixture;
  const agent = { ref, localAgentId: 'agent-a' };
  const room = { ref, roomId: 'room-a' };
  const inputs: Record<(typeof SPACE_IDS)[number], object> = {
    'spaces.list_agents': { ref },
    'spaces.add_agent': agent,
    'spaces.remove_agent': agent,
    'spaces.add_agent_to_room': { ...agent, ...room },
    'spaces.remove_agent_from_room': { ...agent, ...room },
    'spaces.list_direct_messages': { ref },
    'spaces.start_direct_message': { ref, agentMemberId: 'member-b' },
    'spaces.set_agent_direct_messages': { ...agent, accepts: true },
    'spaces.read_agent_direct_message': { ...room, agent: 'agent-a' },
    'spaces.get_standing': room,
    'spaces.accept_rules': { ref, version: 3 },
    'spaces.set_display_name': { ref, displayName: 'Ada L' },
    'spaces.report_message': { ...room, entryId: 'entry-a', reason: 'spam' },
    'spaces.report_member': { ref, memberId: 'member-b', reason: 'spam' },
    'spaces.get_wake_agents_from': { ref },
    'spaces.get_answer_in': { ref },
    'spaces.get_teammate_spend': { ref },
    'spaces.set_wake_agents_from': { ref, wakeAgentsFrom: 'members' },
    'spaces.set_answer_in': { ref, answerIn: ['help'] },
    'spaces.set_teammate_spend': { ref, monthlyLimitUsd: null },
    'spaces.get_administer': { ref },
    'spaces.get_settings': { ref },
    'spaces.get_membership': { ref },
    'spaces.list_members': { ref },
    'spaces.get_rules': { ref },
  };
  const conduct = [
    'spaces.get_standing',
    'spaces.accept_rules',
    'spaces.set_display_name',
    'spaces.report_message',
    'spaces.report_member',
  ] as const;
  const ask = (id: (typeof SPACE_IDS)[number], headers: Record<string, string> = {}) =>
    request(server).post(`/api/capabilities/${id}/invoke`).set(headers).send(inputs[id]);
  const adapterCalls = () =>
    Object.values(fixture.adapter).flatMap((method) => method.mock.calls as unknown[]);

  beforeEach(() => {
    vi.clearAllMocks();
    fixture.effective = fixture.full;
    fixture.lifecycle = 'active';
    fixture.spacesOn = true;
  });

  it('answers the owner as the path does', async () => {
    const byPath = await request(server).get(`${base}/rooms/room-a/standing`);
    const byId = await ask('spaces.get_standing');
    expect(byId.status, byId.text).toBe(200);
    expect(byId.body).toEqual(byPath.body);
    expect((await ask('spaces.accept_rules')).body.rules.acceptedVersion).toBe(3);
    expect(fixture.adapter.acceptRules).toHaveBeenCalledWith(3);
  });

  it('records a report by its capability, and nothing the person wrote', async () => {
    wireAuditTrail({ db, activity, installId: 'inst-1', readOwnerAccount: () => null });
    const note = 'made-up note 7f3a';
    try {
      const reported = await request(server)
        .post('/api/capabilities/spaces.report_message/invoke')
        .send({ ...inputs['spaces.report_message'], note });
      expect(reported.status, reported.text).toBe(200);
      expect(fixture.adapter.reportEntry).toHaveBeenCalledWith('room-a', 'entry-a', {
        reason: 'spam',
        note,
      });
      const rows = () => db.select().from(auditEvents).all();
      await vi.waitFor(() =>
        expect(rows().map((row) => `${row.action} ${row.targetId}`)).toContain(
          'capability.invoked spaces.report_message'
        )
      );
      expect(JSON.stringify(rows())).not.toContain(note);
    } finally {
      resetAuditTrail();
    }
  });

  it.each(SPACE_IDS)('refuses an agent %s, and reaches no space', async (id) => {
    const refused = await ask(id, { 'x-dorkos-agent': 'agent-token' });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe('person_only');
    expect(adapterCalls()).toEqual([]);
  });

  it.each(conduct)('refuses a caller holding an approval token %s', async (id) => {
    const refused = await ask(id, { 'x-dorkos-approval': 'token' });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe('person_only');
    expect(adapterCalls()).toEqual([]);
  });

  it.each(SPACE_IDS)('answers %s with spaces off as it would by path', async (id) => {
    fixture.spacesOn = false;
    const refused = await ask(id);
    expect(refused.status, refused.text).toBe(404);
    expect(refused.body.code).toBe('spaces_disabled');
    expect(adapterCalls()).toEqual([]);
  });
});
