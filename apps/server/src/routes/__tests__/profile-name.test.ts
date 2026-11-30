/**
 * `PATCH /api/profile` — what the operator wants to be called.
 *
 * The whole point of this file is the second describe block. The roster resolves
 * a person's name through a LADDER (`services/identity/operator-profile.ts`), so
 * "the write worked" is not a claim about a column — it is a claim about what
 * `GET /api/team` says afterwards, on BOTH kinds of install: one with an account
 * (where `user.name` is the only rung that can win) and one with login off
 * (where there is no `user` row at all and the stored profile is the only rung
 * a person can reach). A test that only asserted the column would pass against
 * an implementation that changes nothing a person can see.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import type { DisplayNameSource } from '@dorkos/shared/config-schema';
import { user, eq, type Db } from '@dorkos/db';
import { AuthorRegistry, type AuthorRecord } from '../../services/rooms/author-registry.js';
import type { AvatarStore } from '../../services/identity/avatar-store.js';
import { createProfileRouter, type ProfileRouterDeps } from '../profile.js';
import { createTeamRoutes, teamRosterReader, type TeamRouterDeps } from '../team.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { setTeamRosterReader, teamDomain } from '../../services/identity/team-capabilities.js';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const OWNER_USER_ID = 'user-1';

/** The store is irrelevant to a name write; it is here because the router takes one. */
const inertStore: AvatarStore = {
  put: async () => ({ url: '/api/profile/avatar/x' }),
  get: async () => null,
  delete: async () => {},
};

/**
 * The roster on the mount (`team.list`, DOR-4978) over these deps, beside the
 * hand routes, as the app serves them.
 */
function teamGroups(deps: TeamRouterDeps): MountedGroup[] {
  setTeamRosterReader(teamRosterReader(deps));
  return [capabilityGroup(teamDomain), { path: '/api/team', routes: createTeamRoutes(deps) }];
}

describe('PATCH /api/profile', () => {
  const target = swappableServer();
  let db: Db;
  let registry: AuthorRegistry;
  let ownerAuthor: AuthorRecord;
  /** Stands in for `config.profile.displayName`, which is real config on a real install. */
  let storedProfileName: string | null;
  /** Stands in for `config.profile.displayNameSource` — its sibling leaf (DOR-1022). */
  let storedNameSource: DisplayNameSource | null;

  /**
   * An install with an account. `hasAccount: false` is the DEFAULT install
   * (login is optional and off — ADR-0320): no `user` row exists, so the account
   * rung of the ladder is empty and nothing may be written to it.
   */
  function app(hasAccount = true, overrides: Partial<ProfileRouterDeps> = {}) {
    const account = () => (hasAccount ? { id: OWNER_USER_ID } : null);
    const profile = createProfileRouter({
      avatars: inertStore,
      caller: () => ownerAuthor,
      authors: registry,
      ownerAccount: account,
      setAccountImage: () => {},
      setAccountName: (userId, name) =>
        db.update(user).set({ name }).where(eq(user.id, userId)).run(),
      setProfileDisplayName: (displayName, source) => {
        storedProfileName = displayName;
        storedNameSource = source;
      },
      ...overrides,
    });
    const routes = honoGroupListener([
      { path: '/api/profile', routes: profile },
      ...teamGroups({
        authors: registry,
        // The roster is what these tests read back; the rooms reader is a
        // required dependency of the router and answers nothing here.
        rooms: { listRoomsForMember: () => [], listMembersForRooms: () => [] },
        activeClaims: () => [],
        listRooms: () => [],
        sessionActivity: () => Promise.resolve({}),
        ownerAccount: () =>
          hasAccount ? { id: OWNER_USER_ID, name: storedAccountName() ?? '' } : null,
        ownerEmail: () => (hasAccount ? 'dorian@dorkos.ai' : null),
        configDisplayName: () => storedProfileName,
        configDisplayNameSource: () => storedNameSource,
        defaultAgentName: () => null,
      }),
    ]);
    return target.mount(routes);
  }

  function storedAccountName(): string | null {
    return (
      db.select({ name: user.name }).from(user).where(eq(user.id, OWNER_USER_ID)).get()?.name ??
      null
    );
  }

  /** What the roster would show for the person reading it. */
  async function rosterSelfName(server: Server): Promise<string> {
    const res = await request(server).get('/api/team');
    expect(res.status).toBe(200);
    return res.body.members.find((m: { isSelf: boolean }) => m.isSelf).displayName;
  }

  /**
   * Whether the roster would draw a "Suggested by …" note under that name, and
   * whose (DOR-1022). `undefined` is the payload saying "no note".
   */
  async function rosterSelfSuggestedBy(server: Server): Promise<string | null | undefined> {
    const res = await request(server).get('/api/team');
    expect(res.status).toBe(200);
    return res.body.members.find((m: { isSelf: boolean }) => m.isSelf).person?.nameSuggestedBy;
  }

  beforeEach(() => {
    db = createTestDb();
    db.insert(user).values({ id: OWNER_USER_ID, name: 'Dorian', email: 'dorian@dorkos.ai' }).run();
    registry = new AuthorRegistry(db);
    ownerAuthor = registry.bindOwner(OWNER_USER_ID);
    storedProfileName = null;
    storedNameSource = null;
  });

  /**
   * Re-stage as the DEFAULT install: login off, no account record, and the
   * operator is the unbound `'local'` author. Rebuilt from scratch rather than
   * mutated, because `bindOwner` is one-way — and this is the install shape
   * most people actually run, so it gets a real fixture rather than a flag.
   */
  function stageLoginOff(): Server {
    db = createTestDb();
    registry = new AuthorRegistry(db);
    ownerAuthor = registry.localHuman();
    storedProfileName = null;
    storedNameSource = null;
    return app(false);
  }

  describe('what a person sees afterwards', () => {
    it('changes the name on the roster when this install has an account', async () => {
      const server = app(true);
      expect(await rosterSelfName(server)).toBe('Dorian');

      const patched = await request(server).patch('/api/profile').send({ displayName: 'Dorian C' });
      expect(patched.status).toBe(200);
      expect(patched.body).toEqual({ displayName: 'Dorian C' });

      expect(await rosterSelfName(server)).toBe('Dorian C');
    });

    it('changes the name on the roster with login off, where there is no account to write', async () => {
      const server = stageLoginOff();
      // The default install's honest starting point: nothing knows this
      // person's name, so the roster falls all the way through to the literal.
      expect(await rosterSelfName(server)).toBe('You');

      const patched = await request(server).patch('/api/profile').send({ displayName: 'Dorian' });
      expect(patched.status).toBe(200);

      expect(await rosterSelfName(server)).toBe('Dorian');
      // Nothing was written to any account record, because there is none.
      expect(storedAccountName()).toBeNull();
    });

    it('writes both rungs at once, so the two cannot disagree', async () => {
      await request(app(true)).patch('/api/profile').send({ displayName: 'Dorian C' });
      expect(storedAccountName()).toBe('Dorian C');
      expect(storedProfileName).toBe('Dorian C');
    });

    it('marks the name as the person’s own, so the roster stops calling it a suggestion', async () => {
      // The dismissal, end to end (DOR-1022): DorkBot's suggestion is stored,
      // the roster says so, the person saves through this route, and the hint is
      // gone — from the payload the app actually reads, not from a column.
      const server = stageLoginOff();
      storedProfileName = 'Dorian';
      storedNameSource = { kind: 'agent', agentName: 'DorkBot' };
      expect(await rosterSelfSuggestedBy(server)).toBe('DorkBot');

      const patched = await request(server).patch('/api/profile').send({ displayName: 'Dorian C' });
      expect(patched.status).toBe(200);

      expect(storedNameSource).toEqual({ kind: 'operator' });
      expect(await rosterSelfSuggestedBy(server)).toBeUndefined();
    });

    it('clears the hint even when the person saves the very name the agent picked', async () => {
      // The gesture the field's Save button exists for once a hint is showing:
      // "yes, that one is mine". Gate the stamp on a value change and this
      // person can never dismiss it.
      const server = stageLoginOff();
      storedProfileName = 'Dorian';
      storedNameSource = { kind: 'agent', agentName: 'DorkBot' };

      await request(server).patch('/api/profile').send({ displayName: 'Dorian' });

      expect(storedNameSource).toEqual({ kind: 'operator' });
      expect(await rosterSelfSuggestedBy(server)).toBeUndefined();
    });

    it('leaves the author record saying "You", so a room still reads as your own seat', async () => {
      const server = app(true);
      await request(server).patch('/api/profile').send({ displayName: 'Dorian C' });

      // The deliberate divergence (spec §W2.2): a roster has no "you" framing
      // and renders the real name; a room does, and keeps the literal. Writing
      // the author record would relabel every message already posted.
      expect(registry.getById(ownerAuthor.id)?.displayName).toBe('You');
    });
  });

  describe('what it refuses', () => {
    it('refuses an agent — a person’s name is theirs to set', async () => {
      const agent: AuthorRecord = { ...ownerAuthor, kind: 'agent' };
      const res = await request(app(true, { caller: () => agent }))
        .patch('/api/profile')
        .send({ displayName: 'Definitely The Operator' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('operator_only');
      // Refused before either write, not after one of them.
      expect(storedAccountName()).toBe('Dorian');
      expect(storedProfileName).toBeNull();
    });

    it('refuses a human author who is not the owner, and writes NOTHING', async () => {
      // `config.profile.displayName` is install-global rather than per-author,
      // so a second person saving their own name would rewrite the OWNER's
      // roster row. ADR 260727-184933 D6 says no such person can exist locally;
      // this is the guard on that invariant, not a path anything walks.
      const stranger: AuthorRecord = { ...ownerAuthor, id: 'author-stranger' };
      const res = await request(app(true, { caller: () => stranger }))
        .patch('/api/profile')
        .send({ displayName: 'Not The Owner' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('operator_only');
      expect(storedAccountName()).toBe('Dorian');
      // The half that would otherwise have leaked: the config write is not
      // behind the account check unless it is put there deliberately.
      expect(storedProfileName).toBeNull();
    });

    it('refuses an empty name rather than blanking the roster row', async () => {
      const res = await request(app(true)).patch('/api/profile').send({ displayName: '   ' });
      expect(res.status).toBe(400);
      expect(storedAccountName()).toBe('Dorian');
    });

    it('refuses a name longer than the column allows', async () => {
      const res = await request(app(true))
        .patch('/api/profile')
        .send({ displayName: 'x'.repeat(81) });
      expect(res.status).toBe(400);
      expect(storedAccountName()).toBe('Dorian');
    });
  });
});
