/**
 * @vitest-environment node
 *
 * Moving an agent as startup wires it (spec `space-computer-contract` §9, W18),
 * behind the real `/api` chain, the real audit log and real keys: only a person
 * moves an agent, every other caller is refused on every door and leaves a
 * refused row, and each step of a move leaves a row that names the agent, both
 * computers and the person who asked.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, spaceComputerAgentMoves, user, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PERSON_ONLY_CODE } from '@dorkos/shared/capabilities';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createCapabilitiesInvokeRoutes } from '../../routes/capabilities-invoke.js';
import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/approval-wording.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { initAuth } from '../../services/core/auth/index.js';
import { initAgentIdentityService } from '../../services/core/agent-identity/index.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { agentSync } from '../../services/core/hub-relay/agent-sync/agent-sync.js';
import { homeRunnerLeases } from '../../services/core/hub-relay/runner-lease/home-runner-leases.js';
import { resetAgentPathLookup, setAgentPathLookup } from '../../services/mesh/agent-path-lookup.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import {
  auditTrail,
  initAuditTrail,
  resetAuditTrail,
} from '../../services/record/audit/audit-trail.js';
import { installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { agentMoves, spaceComputerStore } from '../../services/space-computers/index.js';
import { agentPlacementDomain } from '../../services/space-computers/placement-capabilities.js';
import { PlacementSync } from '../../services/space-computers/placement-sync.js';
import { setAgentWork, startSpaceComputers, watchPlacedAgentChanges } from '../space-computers.js';

const target = swappableServer();
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const AGENT_PATH = '/projects/scout';

let home: string;
let db: Db;
let cookie: string;
let key: string;
let ownerId: string;
let agentToken: string;
/** The home's own record, and two linked computers. */
let own: string;
let a: string;
let b: string;
/** How many audit rows were there before the test: the log only grows. */
let before: number;
let work: { running: boolean; worksHere: boolean };

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-agent-placement-doors-'));
  initConfigManager(home);
  db = createTestDb();
  const auth = initAuth(db, home);
  const signUp = await auth.api.signUpEmail({
    body: { email: 'owner' + '@' + 'dork.test', password: 'made-up-pass-phrase', name: 'Owner' },
    asResponse: true,
  });
  cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  ownerId = db.select().from(user).get()!.id;
  key = (await auth.api.createApiKey({ body: { userId: ownerId, name: 'nightly' } })).key;
  agentToken = await initAgentIdentityService(db).mint({
    agentPath: AGENT_PATH,
    displayName: 'Scout',
  });
  registerTestHomes([AGENT_PATH]);
  setAgentPathLookup({ getByPath: (p) => (p === AGENT_PATH ? { id: AGENT } : undefined) });
}, 60_000);
afterAll(() => {
  resetAgentPathLookup();
  clearTestHomes();
  rmSync(home, { recursive: true, force: true });
});

/** One linked computer's record id. */
const link = (name: string) =>
  spaceComputerStore()!.createLinked({
    channelComputerId: `${name}-${Math.random()}`,
    name,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;

beforeEach(async () => {
  configManager.set('auth', { ...configManager.get('auth'), enabled: true });
  configManager.set('remoteComputers', { enabled: true });
  before = db.select().from(auditEvents).all().length;
  db.delete(spaceComputerAgentMoves).run();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  installRunRecord(db, { epoch: 'boot-home', ownerHolds: () => true });
  await startSpaceComputers({ db, dorkHome: home, role: 'computer' });
  watchPlacedAgentChanges({
    onAgentsChanged: () => undefined,
    get: (id) => (id === AGENT ? ({ id } as AgentManifest) : undefined),
  });
  work = { running: false, worksHere: false };
  setAgentWork({ running: () => work.running, worksHere: () => work.worksHere });
  new PlacementSync(db).unplace(AGENT);
  own = spaceComputerStore()!
    .all()
    .find((record) => record.kind === 'own')!.id;
  a = link('Garage box');
  b = link('Rented box');
  target.mount(
    honoGroupListener([
      capabilityGroup(agentPlacementDomain),
      {
        path: '/api/capabilities',
        routes: createCapabilitiesInvokeRoutes(
          composeRegistry([agentPlacementDomain], { logger: noopLogger })
        ),
      },
    ])
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  setAgentWork(null);
  uninstallRunRecord();
  resetAuditTrail();
});

const PATH = `/api/agents/${AGENT}/placement`;
const place = (hostId: string, headers: Record<string, string>, agentId = AGENT) =>
  request(target.server).put(`/api/agents/${agentId}/placement`).set(headers).send({ hostId });
const invoke = (hostId: string, headers: Record<string, string>) =>
  request(target.server)
    .post('/api/capabilities/agents.place/invoke')
    .set(headers)
    .send({ agentId: AGENT, hostId });
const person = () => ({ cookie });

/** This test's audit rows, oldest first, once each response has finished. */
async function rows() {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return db.select().from(auditEvents).all().slice(before);
}

/** The agent on A, whose computer holds the lease as `boot`. */
function onA(boot: string): void {
  new PlacementSync(db).place(AGENT, a);
  expect(homeRunnerLeases.grant(a, AGENT, boot)).not.toBeNull();
}

const accountOf = () =>
  new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }).forUser(ownerId)
    .accountId;

describe('who may move an agent', () => {
  /** Each caller that is no person: login on or off, and its headers. */
  const CALLERS: [string, boolean, () => Record<string, string>][] = [
    ['an agent, login on', true, () => ({ cookie, 'x-dorkos-agent': agentToken })],
    ['an agent, login off', false, () => ({ 'x-dorkos-agent': agentToken })],
    ['an approval token, login on', true, () => ({ cookie, [APPROVAL_TOKEN_HEADER]: 'made-up' })],
    ['an approval token, login off', false, () => ({ [APPROVAL_TOKEN_HEADER]: 'made-up' })],
    ['an API key, login on', true, () => ({ authorization: `Bearer ${key}` })],
    // The bar lets a key through with login off; the action itself refuses it.
    ['an API key, login off', false, () => ({ authorization: `Bearer ${key}` })],
  ];
  const DOORS = [
    ['the REST path', place],
    ['/invoke', invoke],
  ] as const;

  for (const [door, call] of DOORS) {
    it.each(CALLERS)(
      `refuses %s on ${door}, moving nothing and leaving one refused row`,
      async (_label, login, headers) => {
        configManager.set('auth', { ...configManager.get('auth'), enabled: login });
        const res = await call(a, headers());
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
        expect(agentMoves()!.where(AGENT)).toEqual({ hostId: own, move: undefined });
        const written = await rows();
        expect(written.map((row) => row.outcome)).toEqual(['refused']);
        expect(written[0]!.action).toMatch(/^http\.(put|post)$/);
      }
    );
  }

  it('refuses a call from inside this process that brings no person', async () => {
    const registry = composeRegistry([agentPlacementDomain], { logger: noopLogger });
    await expect(
      registry.invoke('agents.place', { agentId: AGENT, hostId: a })
    ).rejects.toMatchObject({ payload: { code: PERSON_ONLY_CODE } });
    expect(agentMoves()!.where(AGENT).move).toBeUndefined();
  });

  it('has no MCP tool on either door', () => {
    for (const capability of agentPlacementDomain.capabilities) {
      expect(capability.surfaces.mcp).toBeUndefined();
    }
  });

  it('takes a signed-in person’s move, and tells an agent where it runs', async () => {
    const res = await place(a, person());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ agentId: AGENT, hostId: a, move: { toHostId: a } });
    const read = await request(target.server)
      .get(PATH)
      .set({ cookie, 'x-dorkos-agent': agentToken });
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ hostId: a, move: { phase: 'placed' } });
  });
});

describe('what a person is told', () => {
  it.each([
    [
      'the setting is off',
      (): void => configManager.set('remoteComputers', { enabled: false }),
      409,
      'Turn on other computers in settings first.',
    ],
    ['it runs there already', (): void => onA('boot-1'), 409, 'This agent already runs there.'],
    [
      'it is working',
      (): void => {
        work.running = true;
      },
      409,
      'Wait for its current work to finish, or stop it, then move it.',
    ],
  ] as const)(
    'says why when %s, with a row naming the reason',
    async (_label, set, status, said) => {
      set();
      const res = await place(a, person());
      expect(res.status).toBe(status);
      expect(res.body.detail).toBe(said);
      const [row] = await rows();
      expect(row).toMatchObject({
        action: 'agents.place.refused',
        outcome: 'refused',
        targetId: AGENT,
        actorId: accountOf(),
      });
    }
  );

  it('answers 404 for a computer that isn’t linked and an agent nobody knows', async () => {
    expect((await place('01JZZZZZZZZZZZZZZZZZZZZZZZ', person())).status).toBe(404);
    const unknown = await place(a, person(), '01KJXYKJYW4N8QGQ5W4GB6YA99');
    expect(unknown.status).toBe(404);
    expect(unknown.body.detail).toBe('No agent has that id.');
  });
});

describe('the rows a move leaves', () => {
  it('moves nothing when the row can’t be written, and goes on once it can', async () => {
    onA('boot-1');
    const record = vi.spyOn(auditTrail()!.log, 'record').mockReturnValue(undefined);
    expect((await place(b, person())).status).toBe(500);
    expect(agentMoves()!.where(AGENT)).toEqual({ hostId: a, move: undefined });
    record.mockRestore();
    expect((await place(b, person())).status).toBe(200);
    // The same for a later step: the agent stays where it was until its row is kept.
    const later = vi.spyOn(auditTrail()!.log, 'record').mockReturnValue(undefined);
    homeRunnerLeases.end(a, AGENT);
    agentMoves()!.tick();
    expect(agentMoves()!.where(AGENT)).toMatchObject({ hostId: a, move: { phase: 'draining' } });
    later.mockRestore();
    agentMoves()!.tick();
    expect(agentMoves()!.where(AGENT)).toMatchObject({ hostId: b, move: { phase: 'placed' } });
  });

  it('names the person, the agent and both computers on the ask and on the placing', async () => {
    onA('boot-1');
    // The old computer is away: nothing answers the remove.
    expect((await place(b, person())).status).toBe(200);
    let written = await rows();
    expect(written.map((row) => row.action)).toEqual(['agents.place.asked']);
    expect(written[0]).toMatchObject({
      actorId: accountOf(),
      outcome: 'ok',
      targetId: AGENT,
      reason: `Asked by ${accountOf()}`,
    });
    const change = JSON.stringify(written[0]!.change);
    for (const named of [hostRefOf(a), 'Garage box', hostRefOf(b), 'Rented box']) {
      expect(change).toContain(named);
    }
    // Its lease ran out in the home's view, with no word from it.
    homeRunnerLeases.end(a, AGENT);
    agentMoves()!.tick();
    written = await rows();
    expect(written.map((row) => row.action)).toEqual(['agents.place.asked', 'agents.place.placed']);
    expect(written[1]!.reason).toBe(`Asked by ${accountOf()}; no computer could still run it`);
    // The step is DorkOS's own; the person who asked is named in its reason.
    expect(written[1]!.actorId).toBe(auditTrail()!.accounts.system().accountId);
    expect(JSON.stringify(written[1]!.change)).toBe(change);
  });

  it('names the computer and its boot when it gave the agent up early', async () => {
    onA('boot-7');
    vi.spyOn(agentSync()!, 'remove').mockResolvedValue({ kind: 'removed', releasedBy: 'boot-7' });
    await place(own, person());
    const written = await rows();
    expect(written.map((row) => row.action)).toEqual([
      'agents.place.asked',
      'agents.place.placed',
      'agents.place.done',
    ]);
    expect(written[1]!.reason).toBe(
      `Asked by ${accountOf()}; ${hostRefOf(a)}, boot boot-7, gave the agent up`
    );
    expect(agentMoves()!.where(AGENT)).toEqual({ hostId: own, move: undefined });
  });
});
