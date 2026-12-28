/**
 * A real install for the room-author doors (DOR-4978): a real database, Better
 * Auth with a registered owner, the rooms store `resolveCaller` reads, and one
 * request builder per caller kind the parity matrix names. A test hands it the
 * route groups to serve, which run behind the real `/api` chain.
 *
 * The caller kinds, each in the posture it really arrives in:
 *
 * - `person, login on`: the owner's browser session, at this computer.
 * - `person, login off`: no session while an owner exists (the default once
 *   someone registered and turned login off again).
 * - `verified agent`: an agent whose token resolved (set after the chain, as
 *   the identity step would), login off.
 * - `unverified token`: an `X-DorkOS-Agent` token that resolves to nobody.
 * - `program key`: the owner's API key, login on.
 * - `network`: the owner's network sign-in, on the network route, login on.
 *
 * @module routes/__tests__/room-author-harness
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import { afterAll, beforeAll, expect } from 'vitest';
import request, { type Test } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { agents, createDb, runMigrations, type Db } from '@dorkos/db';
import { getAuth, initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { networkSignInCookie } from '../../services/core/auth/__tests__/network-test-sign-in.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import type { AuthorRegistry } from '../../services/rooms/author-registry.js';
import { setReadCursorService } from '../../services/core/read-cursor-service.js';
import { setAgentPathLookup } from '../../services/mesh/agent-path-lookup.js';
import { setCallerOwnerReader } from '../capability-caller.js';
import {
  setAgentHomeRegistry,
  type AgentIdentity,
} from '../../services/core/agent-identity/index.js';
import type { ProfileDoorDeps } from '../../services/identity/doors/profile-capabilities.js';
import { profileDoorDeps } from '../profile.js';
import type { ReadStateDoorDeps } from '../../services/identity/doors/read-state-capability.js';
import { honoGroupListener, type MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { env } from '../../env.js';

/** The caller kinds the parity matrix covers. */
export const CALLER_KINDS = [
  'person, login on',
  'person, login off',
  'verified agent',
  'unverified token',
  'program key',
  'network',
] as const;

/** One caller kind. */
export type CallerKind = (typeof CALLER_KINDS)[number];

/** The agent the `verified agent` caller is. */
export const ANA_PATH = '/agents/ana';
const ANA: AgentIdentity = {
  agentPath: ANA_PATH,
  displayName: 'Ana',
  createdAt: new Date(0).toISOString(),
};

/** A token that verified, for a folder no agent is registered in. */
const GHOST: AgentIdentity = { ...ANA, agentPath: '/agents/ghost', displayName: 'Ghost' };
/** Ana, after her access was turned off. */
const REVOKED: AgentIdentity = { ...ANA, inactive: 'revoked' };
/** Ana, on a token that ran out. */
const EXPIRED: AgentIdentity = { ...ANA, inactive: 'expired' };

const HOST = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${HOST}`;
const INGRESS = 'x-test-ingress';
const AS_AGENT = 'x-test-agent';
const UNVERIFIABLE = 'dork_agent_this-token-resolves-to-nobody';
const OWNER = { email: 'owner' + '@' + 'northwind.example.test', password: 'made-up-horse-staple' };

/** What a test reads off the install. */
export interface RoomAuthorInstall {
  /** A request as one caller kind; sets the login posture that kind arrives in. */
  as(kind: CallerKind, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** A request from an agent whose token verified for a folder no agent is registered in. */
  asUnregisteredAgent(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** A request with no session, login on and an owner present. */
  asNoSessionLoginOn(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** A request with the owner's real API key, login off and an owner present. */
  asProgramKeyLoginOff(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** A request with no session over the network or a tunnel, login off. */
  asUnsignedFrom(
    via: 'lan' | 'own-tunnel',
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    url: string
  ): Test;
  /** A request from an agent whose access was turned off. */
  asRevokedAgent(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** The rooms store's author registry `resolveCaller` reads. */
  authors(): AuthorRegistry;
  /** The profile doors' deps, over the real registry; the writers record nothing. */
  profileDeps(overrides?: {
    setAccountName?: (userId: string, name: string) => void;
  }): ProfileDoorDeps;
  /** The read-state door's deps, over the real stores. */
  readStateDeps(): ReadStateDoorDeps;
  /** The owner's account id. */
  ownerId(): string;
  /** An outside account's author id, which the owner may claim. */
  externalAuthorId(): string;
  /** The install's own database and DorkOS home, for a test that builds a store over them. */
  stores(): { db: Db; home: string };
  /** Serve these groups from now on. */
  serve(groups: readonly MountedGroup[]): void;
}

/**
 * Build the install once for a test file.
 *
 * @param groups - The groups to serve first.
 * @param opts - `isOwnerMadeAgent`: which agents the owner made, by id; none by default.
 */
export function roomAuthorInstall(
  groups: () => readonly MountedGroup[],
  opts: { isOwnerMadeAgent?: (agentId: string) => boolean } = {}
): RoomAuthorInstall {
  const target = swappableServer();
  let home: string;
  let db: Db;
  let rooms: ReturnType<typeof createRoomSubsystem>;
  let cookie = '';
  let networkCookie = '';
  let apiKey = '';
  let external = '';

  function serve(list: readonly MountedGroup[]): void {
    const chain = honoGroupListener(list, {
      before: async (c, next) => {
        const agent = c.req.header(AS_AGENT);
        const known = { ana: ANA, ghost: GHOST, revoked: REVOKED, expired: EXPIRED };
        if (agent) c.set('agentIdentity', known[agent as keyof typeof known]);
        await next();
      },
    });
    const listener: RequestListener = (req, res) => {
      const via = req.headers[INGRESS];
      if (via === 'lan' || via === 'own-tunnel') markIngress(req, via);
      chain(req, res);
    };
    target.mount(listener);
  }

  function as(kind: CallerKind, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string) {
    const loginOn = kind === 'person, login on' || kind === 'program key' || kind === 'network';
    configManager.set('auth', { enabled: loginOn });
    const req = request(target.server)[method](url).set('Host', HOST).set('Origin', ORIGIN);
    if (kind === 'person, login on') req.set('Cookie', cookie);
    if (kind === 'network') req.set('Cookie', networkCookie).set(INGRESS, 'lan');
    if (kind === 'program key') req.set('Authorization', `Bearer ${apiKey}`);
    if (kind === 'verified agent') req.set(AS_AGENT, 'ana');
    if (kind === 'unverified token') req.set('X-DorkOS-Agent', UNVERIFIABLE);
    return req;
  }

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), 'room-author-'));
    initConfigManager(home);
    db = createDb(path.join(home, 'dork.db'));
    runMigrations(db);
    const auth = initAuth(db, home);
    rooms = createRoomSubsystem({ db, ...opts });
    setRoomService(rooms.service);
    setReadCursorService(rooms.readCursors);
    const now = new Date(0).toISOString();
    db.insert(agents)
      .values({
        id: 'ULID_ANA',
        name: 'ana',
        displayName: 'Ana',
        runtime: 'claude-code',
        projectPath: ANA_PATH,
        behaviorJson: '{"responseMode":"always"}',
        registeredAt: now,
        updatedAt: now,
      })
      .run();
    setAgentHomeRegistry({
      isRegisteredHome: (dir) => dir === ANA_PATH,
      listRegisteredHomes: () => [ANA_PATH],
      managedWorkspaceOwner: () => null,
      roomsDir: null,
    });
    setAgentPathLookup({ getByPath: (p) => (p === ANA_PATH ? { id: 'ULID_ANA' } : undefined) });
    // `context.caller` names the owner by the reader boot hands it (`core-stores.ts`).
    setCallerOwnerReader(() => readOwnerAccount()?.id ?? null);
    const signUp = await auth.api.signUpEmail({
      body: { ...OWNER, name: 'Northwind owner' },
      asResponse: true,
    });
    expect(signUp.status).toBe(200);
    cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const owner = readOwnerAccount()!;
    apiKey = (await auth.api.createApiKey({ body: { userId: owner.id, name: 'parity' } })).key;
    networkCookie = await networkSignInCookie(getAuth()!, HOST);
    external = rooms.service.authorRegistry.resolveExternal({
      platformType: 'telegram',
      instanceId: 'northwind-bot',
      platformUserId: '4242',
      displayName: 'Sam on Telegram',
    }).id;
    serve(groups());
  }, 60_000);

  afterAll(() => {
    setAgentPathLookup(undefined);
    setAgentHomeRegistry(undefined);
    setCallerOwnerReader(() => null);
    configManager.set('auth', { enabled: false });
    db?.$client.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  return {
    as,
    asUnregisteredAgent: (method, url) =>
      as('person, login off', method, url).set(AS_AGENT, 'ghost'),
    asNoSessionLoginOn: (method, url) => {
      const req = as('person, login off', method, url);
      configManager.set('auth', { enabled: true });
      return req;
    },
    asProgramKeyLoginOff: (method, url) => {
      const req = as('program key', method, url);
      configManager.set('auth', { enabled: false });
      return req;
    },
    asUnsignedFrom: (via, method, url) => as('person, login off', method, url).set(INGRESS, via),
    asRevokedAgent: (method, url) => as('person, login off', method, url).set(AS_AGENT, 'revoked'),
    authors: () => rooms.service.authorRegistry,
    profileDeps: (overrides = {}) =>
      profileDoorDeps({
        avatars: { delete: async () => undefined },
        authors: rooms.service.authorRegistry,
        ownerAccount: () => readOwnerAccount(),
        setAccountImage: () => undefined,
        setAccountName: () => undefined,
        setProfileDisplayName: () => undefined,
        ...overrides,
      }),
    readStateDeps: () => ({
      cursors: rooms.readCursors,
      setRoomCursor: (roomId, authorId, seq) => {
        rooms.service.setReadCursor(roomId, authorId, seq);
      },
      personSeen: () => undefined,
    }),
    ownerId: () => readOwnerAccount()!.id,
    externalAuthorId: () => external,
    stores: () => ({ db, home }),
    serve,
  };
}
