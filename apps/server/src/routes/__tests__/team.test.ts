/**
 * `GET /api/team` and a member's rooms over HTTP: the envelope, the codes, no
 * write path, and no failed source failing the request (ADR 260806-222535).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { agents, authors, type Db } from '@dorkos/db';
import { MemberRoomsResponseSchema, TeamRosterResponseSchema } from '@dorkos/shared/team-schemas';
import { AuthorRegistry } from '../../services/rooms/author-registry.js';
import { RoomStore } from '../../services/rooms/room-store.js';
import {
  teamMemberRoomsReader,
  teamRosterReader,
  type TeamMeshReader,
  type TeamRouterDeps,
} from '../team.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import {
  setTeamMemberRoomsReader,
  setTeamRosterReader,
  teamDomain,
} from '../../services/identity/team-capabilities.js';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { TeamAgentSource } from '../../services/identity/aggregate-team.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

const OWNER_USER_ID = 'user-1';

/** Where Ana lives — the path the mesh strips and this route joins back on. */
const ANA_PATH = '/Users/dalton/agents/ana';

const ANA: TeamAgentSource = {
  id: 'agent-ana',
  name: 'ana',
  displayName: 'Ana',
  runtime: 'claude-code',
  // As the PUBLIC mesh listing hands it over: `namespace` and `projectPath`
  // stripped by `toManifest()`. The route puts the path back from
  // `listWithPaths()`; the namespace stays gone.
  registeredAt: '2026-08-01T00:00:00.000Z',
  healthStatus: 'active',
};

const DORKBOT: TeamAgentSource = {
  id: 'agent-dorkbot',
  name: 'dorkbot',
  displayName: 'DorkBot',
  runtime: 'claude-code',
  isSystem: true,
  registeredAt: '2026-07-01T00:00:00.000Z',
  healthStatus: 'stale',
};

/** The team reads on the mount (`team.list`, `team.member_rooms`, DOR-4978) over these deps. */
function teamGroups(deps: TeamRouterDeps): MountedGroup[] {
  setTeamRosterReader(teamRosterReader(deps));
  setTeamMemberRoomsReader(teamMemberRoomsReader(deps));
  return [capabilityGroup(teamDomain)];
}

describe('GET /api/team', () => {
  let db: Db;
  let registry: AuthorRegistry;
  let rooms: RoomStore;
  let ownerAuthorId: string;

  function app(overrides: Partial<TeamRouterDeps> = {}) {
    const mesh: TeamMeshReader = {
      listWithHealth: () => [ANA, DORKBOT],
      listWithPaths: () => [{ id: ANA.id, projectPath: ANA_PATH }],
    };
    return honoGroupListener(
      teamGroups({
        authors: registry,
        rooms,
        meshCore: mesh,
        activeClaims: () => [],
        listRooms: () => [],
        sessionActivity: () => Promise.resolve({}),
        ownerAccount: () => ({ id: OWNER_USER_ID, name: 'Dalton' }),
        ownerEmail: () => 'dalton@example.com',
        configDisplayName: () => null,
        configDisplayNameSource: () => null,
        defaultAgentName: () => 'ana',
        ...overrides,
      })
    );
  }

  beforeEach(() => {
    db = createTestDb();
    registry = new AuthorRegistry(db);
    rooms = new RoomStore(db);
    ownerAuthorId = registry.bindOwner(OWNER_USER_ID).id;
  });

  it('pages the roster in its own order, and refuses a cursor it did not give', async () => {
    const server = fixtureTarget.mount(app());
    const first = await request(server).get('/api/team?limit=2');
    const rest = await request(server).get('/api/team').query({ cursor: first.body.nextCursor });
    const ids = [...first.body.members, ...rest.body.members].map((m: { id: string }) => m.id);
    expect(ids).toEqual([ownerAuthorId, 'agent-ana', 'agent-dorkbot']);
    expect(rest.body.nextCursor).toBeNull();
    expect((await request(server).get('/api/team?cursor=bm9wZQ')).status).toBe(400);
  });

  it('serves one roster of people and agents', async () => {
    const res = await request(fixtureTarget.mount(app())).get('/api/team');

    expect(res.status).toBe(200);
    expect(TeamRosterResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.members.map((m: { id: string }) => m.id)).toEqual([
      ownerAuthorId,
      'agent-ana',
      'agent-dorkbot',
    ]);
    expect(res.body.warnings).toBeUndefined();
  });

  it('waits for nicknames, then serves each agent’s own', async () => {
    // Ana has none until the registry is asked, as on the first read after an upgrade.
    let ana = ANA;
    const meshCore: TeamMeshReader = {
      listWithHealth: () => [ana, DORKBOT],
      listWithPaths: () => [],
      ensureNicknames: async () => {
        ana = { ...ANA, nickname: 'Example Name' };
      },
    };
    const res = await request(fixtureTarget.mount(app({ meshCore }))).get('/api/team');
    const nicknames = res.body.members.map((m: { nickname?: string }) => m.nickname);
    expect(nicknames).toEqual([undefined, 'Example Name', undefined]);
  });

  it('names the operator and marks their row as the self row', async () => {
    const res = await request(fixtureTarget.mount(app())).get('/api/team');
    const self = res.body.members.find((m: { isSelf: boolean }) => m.isSelf);

    expect(self.displayName).toBe('Dalton');
    expect(self.person.email).toBe('dalton@example.com');
  });

  it('answers 200 with a warning when the mesh read throws', async () => {
    const res = await request(
      fixtureTarget.mount(
        app({
          meshCore: {
            listWithHealth: () => {
              throw new Error('mesh registry unavailable');
            },
            listWithPaths: () => [],
          },
        })
      )
    ).get('/api/team');

    expect(res.status).toBe(200);
    expect(res.body.members).toHaveLength(1);
    expect(res.body.warnings).toEqual([{ source: 'agents', message: 'mesh registry unavailable' }]);
  });

  it('answers 200 with a warning when the mesh never started', async () => {
    const res = await request(fixtureTarget.mount(app({ meshCore: undefined }))).get('/api/team');

    expect(res.status).toBe(200);
    expect(res.body.members).toHaveLength(1);
    expect(res.body.warnings?.[0]?.source).toBe('agents');
  });

  it('claims nobody as the operator when a bound install loses its account row', async () => {
    // The defensive case, not the common one: this install HAS been bound to an
    // account (`bindOwner` ran in setup), and then the account row went missing.
    // Nothing matches `'local'` any more, so the roster honestly claims no self
    // rather than promoting whoever happens to be first. The ordinary
    // no-account install — the `'local'` sentinel, never bound — is covered in
    // `aggregate-team.test.ts` under "a fresh install that has never had an
    // account", where `isSelf` IS true.
    const res = await request(fixtureTarget.mount(app({ ownerAccount: () => null }))).get(
      '/api/team'
    );

    expect(res.status).toBe(200);
    expect(res.body.members[0]?.displayName).toBe('You');
    expect(res.body.members[0]?.isSelf).toBe(false);
  });

  describe('no read can 500 the roster', () => {
    // Each of these was a 500 before the degradation envelope covered every
    // read, not just the two registries. The contract is that a roster which
    // cannot say your name still lists your agents.
    const boom = () => {
      throw new Error('boom');
    };

    it.each([
      ['the owner-account lookup', { ownerAccount: boom }, 'operator'],
      ['the owner-email lookup', { ownerEmail: boom }, 'operator'],
      ['the profile display name', { configDisplayName: boom }, 'config'],
      ['the default-agent setting', { defaultAgentName: boom }, 'config'],
    ])('answers 200 when %s throws', async (_label, override, source) => {
      const res = await request(fixtureTarget.mount(app(override as Partial<TeamRouterDeps>))).get(
        '/api/team'
      );

      expect(res.status).toBe(200);
      // The roster is whole: one person plus both agents.
      expect(res.body.members).toHaveLength(3);
      expect(res.body.warnings?.[0]?.source).toBe(source);
    });

    it('still names the operator when only the email lookup throws', async () => {
      const res = await request(fixtureTarget.mount(app({ ownerEmail: boom }))).get('/api/team');
      // The account read failed as a whole, so the name falls to the next rung
      // rather than to a half-built account object.
      expect(res.body.members.find((m: { isSelf: boolean }) => m.isSelf)).toBeUndefined();
      expect(res.body.members[0]?.displayName).toBe('You');
    });
  });

  describe('what the profile reads (spec `profile-unification` §3.1)', () => {
    /**
     * Ana's author row, stamped with the mesh occupancy the roster joins claims
     * on. Written through the real registries, because the join under test is
     * `mintedForManifestId` → author id → claim, and a hand-made id would prove
     * only that a map lookup works.
     */
    function mintAnaAuthor(): string {
      const now = new Date().toISOString();
      db.insert(agents)
        .values({
          id: ANA.id,
          name: 'ana',
          displayName: 'Ana',
          runtime: 'claude-code',
          projectPath: ANA_PATH,
          registeredAt: now,
          updatedAt: now,
        })
        .run();
      return registry.resolveAgent(ANA_PATH, 'Ana').id;
    }

    it('puts the project path back on a local agent, and leaves the namespace off', async () => {
      const res = await request(fixtureTarget.mount(app())).get('/api/team');
      const ana = res.body.members.find((m: { id: string }) => m.id === ANA.id);

      // Joined from `listWithPaths()`, which is the only reader here entitled to
      // it: the public listing this route also calls has it stripped.
      expect(ana.agent.projectPath).toBe(ANA_PATH);
      expect(ana.agent.namespace).toBeUndefined();
      // An agent the paths listing does not know stays pathless rather than
      // borrowing one.
      const dorkbot = res.body.members.find((m: { id: string }) => m.id === DORKBOT.id);
      expect(dorkbot.agent.projectPath).toBeUndefined();
    });

    it('reports the room an agent is mid-turn in, by name', async () => {
      const authorId = mintAnaAuthor();
      const res = await request(
        fixtureTarget.mount(
          app({
            activeClaims: () => [
              { roomId: 'room-1', authorId, claimedAt: '2026-08-16T10:00:00.000Z' },
            ],
            listRooms: () => [{ id: 'room-1', name: 'team' }],
          })
        )
      ).get('/api/team');

      expect(TeamRosterResponseSchema.safeParse(res.body).success).toBe(true);
      expect(res.body.members.find((m: { id: string }) => m.id === ANA.id).agent.activity).toEqual({
        working: { roomId: 'room-1', roomName: 'team', since: '2026-08-16T10:00:00.000Z' },
        lastActiveAt: null,
      });
    });

    it('dates an agent from its newest session, keyed on the path it just recovered', async () => {
      const res = await request(
        fixtureTarget.mount(
          app({
            sessionActivity: () => Promise.resolve({ [ANA_PATH]: '2026-08-15T09:00:00.000Z' }),
          })
        )
      ).get('/api/team');

      expect(res.body.members.find((m: { id: string }) => m.id === ANA.id).agent.activity).toEqual({
        working: null,
        lastActiveAt: '2026-08-15T09:00:00.000Z',
      });
    });

    it('answers 200 with a warning when a claim or session read throws', async () => {
      const res = await request(
        fixtureTarget.mount(
          app({
            activeClaims: () => {
              throw new Error('dispatcher unavailable');
            },
            sessionActivity: () => Promise.reject(new Error('runtime unavailable')),
          })
        )
      ).get('/api/team');

      expect(res.status).toBe(200);
      // Every row still there, and every agent honestly says it knows nothing
      // about what it is doing — never a failed roster.
      expect(res.body.members).toHaveLength(3);
      expect(res.body.members.find((m: { id: string }) => m.id === ANA.id).agent.activity).toEqual({
        working: null,
        lastActiveAt: null,
      });
      expect(res.body.warnings.map((w: { source: string }) => w.source)).toEqual([
        'claims',
        'sessions',
      ]);
    });

    it('stamps the operator as here now, and nobody else', async () => {
      registry.resolveExternal({
        platformType: 'telegram',
        instanceId: 'inst-1',
        platformUserId: 'tg-9',
        displayName: 'Priya',
      });
      const before = Date.now();
      const res = await request(fixtureTarget.mount(app())).get('/api/team');

      const self = res.body.members.find((m: { isSelf: boolean }) => m.isSelf);
      // No slack (DOR-1716). The stamp is written while this request is being
      // served, so `before` is a bound it cannot precede; a second of tolerance
      // only bought the assertion the ability to accept a stamp left over from
      // something that ran BEFORE the request — which is the one thing it is
      // here to rule out. Its service-level sibling in
      // `aggregate-team.test.ts` already writes it this way.
      expect(Date.parse(self.person.lastSeenAt)).toBeGreaterThanOrEqual(before);
      const priya = res.body.members.find(
        (m: { displayName: string }) => m.displayName === 'Priya'
      );
      expect(priya.person.lastSeenAt).toBeNull();
    });
  });

  it('has no write path', async () => {
    const server = app();
    expect(
      (await request(fixtureTarget.mount(server)).post('/api/team').send({ id: 'x' })).status
    ).toBe(404);
    expect((await request(fixtureServer).patch('/api/team/x').send({})).status).toBe(404);
    expect((await request(fixtureServer).delete('/api/team/x')).status).toBe(404);
  });
});

describe('GET /api/team/:memberId/rooms', () => {
  let db: Db;
  let registry: AuthorRegistry;
  let rooms: RoomStore;
  let ownerAuthorId: string;

  function app(overrides: Partial<TeamRouterDeps> = {}) {
    const mesh: TeamMeshReader = {
      listWithHealth: () => [ANA, DORKBOT],
      listWithPaths: () => [{ id: ANA.id, projectPath: ANA_PATH }],
    };
    return honoGroupListener(
      teamGroups({
        authors: registry,
        rooms,
        meshCore: mesh,
        activeClaims: () => [],
        listRooms: () => [],
        sessionActivity: () => Promise.resolve({}),
        ownerAccount: () => ({ id: OWNER_USER_ID, name: 'Dalton' }),
        ownerEmail: () => 'dalton@example.com',
        configDisplayName: () => null,
        configDisplayNameSource: () => null,
        defaultAgentName: () => 'ana',
        ...overrides,
      })
    );
  }

  /** The author row an agent gets the first time it is in a room. */
  function agentAuthor(id: string, path: string, manifestId: string): string {
    db.insert(authors)
      .values({
        id,
        kind: 'agent',
        naturalKey: path,
        displayName: id,
        mintedForManifestId: manifestId,
        createdAt: '2026-08-01T00:00:00.000Z',
      })
      .run();
    return id;
  }

  beforeEach(() => {
    db = createTestDb();
    registry = new AuthorRegistry(db);
    rooms = new RoomStore(db);
    ownerAuthorId = registry.bindOwner(OWNER_USER_ID).id;
    const anaAuthorId = agentAuthor('author-ana', '/work/ana', ANA.id);
    const dorkbotAuthorId = agentAuthor('author-dorkbot', '/dork/dorkbot', DORKBOT.id);
    rooms.createRoom(
      {
        id: 'team-room',
        kind: 'channel',
        slug: 'team',
        title: 'Team',
        topic: null,
        createdAt: '2026-08-01T00:00:00.000Z',
      },
      [ownerAuthorId, anaAuthorId, dorkbotAuthorId].map((authorId) => ({
        authorId,
        responseMode: 'engaged' as const,
        joinedAt: '2026-08-01T00:00:00.000Z',
      }))
    );
  });

  it('lists the rooms a person is in', async () => {
    const res = await request(fixtureTarget.mount(app())).get(`/api/team/${ownerAuthorId}/rooms`);

    expect(res.status).toBe(200);
    expect(MemberRoomsResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.rooms).toEqual([
      { id: 'team-room', name: 'Team', slug: 'team', kind: 'channel', memberCount: 3 },
    ]);
  });

  it('lists the rooms an agent is in, addressed by its manifest id', async () => {
    const res = await request(fixtureTarget.mount(app())).get(`/api/team/${ANA.id}/rooms`);

    expect(res.status).toBe(200);
    expect(res.body.rooms.map((room: { id: string }) => room.id)).toEqual(['team-room']);
  });

  it('lists the rooms the system agent is in', async () => {
    const res = await request(fixtureTarget.mount(app())).get(`/api/team/${DORKBOT.id}/rooms`);

    expect(res.status).toBe(200);
    expect(res.body.rooms.map((room: { id: string }) => room.id)).toEqual(['team-room']);
  });

  it('answers 404 for an id this install has never heard of', async () => {
    const res = await request(fixtureTarget.mount(app())).get('/api/team/nobody/rooms');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
  });

  it('answers an empty list for an agent that has not been in a room yet', async () => {
    // On the roster (the mesh has it), with no author row — the state every
    // newly registered agent is in. A 404 here would put an error on the
    // profile of a perfectly ordinary agent.
    const fresh: TeamAgentSource = { ...ANA, id: 'agent-new', name: 'new' };
    const res = await request(
      fixtureTarget.mount(
        app({ meshCore: { listWithHealth: () => [ANA, DORKBOT, fresh], listWithPaths: () => [] } })
      )
    ).get('/api/team/agent-new/rooms');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rooms: [] });
  });

  it('still answers for authors when the mesh never started', async () => {
    // The degraded case: without the registry, an id with no author row can no
    // longer be told from an unknown one — but everybody who has ever been in a
    // room still resolves, which is everybody this page asks about.
    const res = await request(fixtureTarget.mount(app({ meshCore: undefined }))).get(
      `/api/team/${ANA.id}/rooms`
    );

    expect(res.status).toBe(200);
    expect(res.body.rooms).toHaveLength(1);
  });

  it('answers 500 when the room store cannot be read', async () => {
    const res = await request(
      fixtureTarget.mount(
        app({
          rooms: {
            listRoomsForMember: () => {
              throw new Error('database is locked');
            },
            listMembersForRooms: () => [],
          },
        })
      )
    ).get(`/api/team/${ownerAuthorId}/rooms`);

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('internal_error');
  });

  it('refuses an agent, which could otherwise enumerate the operator’s DMs', async () => {
    // The route takes ANY member's id, so an agent that could call it would read
    // the title of every DM the operator has — walking around the membership
    // scope `listRoomsForMember` exists to impose by asking about somebody else.
    const res = await request(fixtureTarget.mount(app()))
      .get(`/api/team/${ownerAuthorId}/rooms`)
      .set('x-dorkos-agent', 'some-agent-token');

    expect(res.status).toBe(403);
    expect(res.type).toBe('application/problem+json');
    expect(res.body.code).toBe('person_only');
  });

  it('leaves an agent’s author id out of the id space it answers for', async () => {
    // The roster hands out manifest ULIDs for agents and author ids for people.
    // Accepting an agent's author id would be a third id space nothing produces.
    const res = await request(fixtureTarget.mount(app())).get('/api/team/author-ana/rooms');

    expect(res.status).toBe(404);
  });
});
