/**
 * Every write capability declares where it runs: on the home (`HUB_OWNED_ACTIONS`), nowhere an
 * agent can reach (its own bar), or on the agent computer (`RUNS_HERE`, each with why). A read
 * is filed nowhere: its id and its REST path only have to give one answer.
 *
 * Read from the full composed registry, so a service that is off hides nothing, and asked of the
 * registry's own gate, which reads no feature switch: a switch lives at the HTTP door, in front
 * of it. A tool a mini app adds joins at run time, so this file cannot see it.
 *
 * @vitest-environment node
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { HUB_OWNED_ACTIONS } from '@dorkos/shared/hub-owned-actions';
import { env } from '../../../../env.js';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { registerNotifyUserHold } from '../../../../startup/steps/capability-wiring/notify-user-hold.js';
import { registerRoomWriteHolds } from '../../../../startup/steps/capability-wiring/room-write-holds.js';
import { writesComputerRecord } from '../../../space-computers/record-writes.js';
import type { CapabilityDefinition } from '../../capabilities/capability-definition.js';
import { mintDocumentActorPass } from '../../capabilities/context/document-actor.js';
import { gateViewOf } from '../../capabilities/declarations/gate-action.js';
import { CAPABILITY_SERVICES } from '../../capabilities/declarations/requires.js';
import { capabilityInputObject } from '../../capabilities/input-projection.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../capabilities/permission-enforcement.js';
import { markedHoldByInput } from '../../capabilities/pre-gate-refusals.js';
import { composeRegistry } from '../../capabilities/registry.js';
import { CapabilityGateRefusal } from '../../capabilities/tier-enforcement.js';
import { handComputerRecordRule, wireRuleOf } from '../../capabilities/wire/wire-table.js';
import { initConfigManager } from '../../config-manager.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { isAgentComputerSealedPath } from '../agent-gate.js';
import { agentComputerRouteRefusal } from '../agent-writes.js';
import {
  AS_AT_HOME,
  DECIDED_BY_INPUT,
  HAND_ROUTES,
  OWN_PATH_READS,
  RUNS_HERE,
  TOOL_ONLY,
  WRITES_BY_NAME,
} from './write-capabilities.fixtures.js';

handComputerRecordRule(writesComputerRecord);

/** Every route the server serves (`METHOD /path`). */
const ROUTES = fileURLToPath(
  new URL('../../../../http/__tests__/route-census.baseline.json', import.meta.url)
);

const HOME_LIST = 'packages/shared/src/hub-owned-actions.ts';
const HERE_LIST =
  'apps/server/src/services/core/agent-computer/__tests__/write-capabilities.fixtures.ts';

/** What the check reads of a capability. */
type Checked = Pick<CapabilityDefinition, 'id' | 'tier' | 'surfaces' | 'gateActionId'>;

/** The name every list and the gate itself know a capability by. */
const gateName = (capability: Checked): string => gateViewOf(capability as CapabilityDefinition).id;

/** Whether a capability writes: any tier but a read, any method but `GET`, or named by hand. */
function writes(capability: Checked): boolean {
  const method = capability.surfaces.http?.method;
  return (
    capability.tier !== 'observe' ||
    (method !== undefined && method !== 'get') ||
    WRITES_BY_NAME.includes(gateName(capability))
  );
}

/** Whether a capability's own bar refuses an agent before its handler. Proven below, by the gate. */
function hasOwnBar({ surfaces: { http } }: Checked): boolean {
  return (
    http?.audience === 'person' ||
    http?.callerBar === 'program' ||
    http?.callerBar === 'agent-shell'
  );
}

/** Every place a write is filed. A write the home keeps needs no second look at its own bar. */
function placesOf(capability: Checked, here = RUNS_HERE): string[] {
  const id = gateName(capability);
  const home = HUB_OWNED_ACTIONS.has(id) || capability.tier === 'destructive';
  return [
    ...(home ? ['home'] : []),
    ...(!home && hasOwnBar(capability) ? ['own bar'] : []),
    ...(here.has(id) ? ['here'] : []),
  ];
}

/** Whether an agent on an agent computer gets past the HTTP gate on a route. */
const routeRuns = (method: string, path: string): boolean =>
  agentComputerRouteRefusal(method, path.replace(/\{[^}]+\}|:[^/]+/g, 'p1')) === null;

/**
 * Whether a write's id through `/invoke` and the REST path that does the same job answer an
 * agent differently, either way round. A route nobody declared on the capability cannot be
 * paired with it by the registry, so a write that runs here says which one it is, or that there
 * is none (`HAND_ROUTES`).
 */
function doorsDiffer(capability: Checked, idRuns: boolean): string[] {
  const { http } = capability.surfaces;
  const id = gateName(capability);
  if (TOOL_ONLY.has(id)) return [];
  if (!http) {
    if (!idRuns || HAND_ROUTES.has(id)) return [];
    return [
      `${id}: runs here and declares no REST path. Name its route in HAND_ROUTES in ${HERE_LIST}.`,
    ];
  }
  if (http.method === 'get' || routeRuns(http.method, http.path) === idRuns) return [];
  const [route, action] = idRuns ? ['is refused', 'runs'] : ['runs', 'is refused'];
  return [
    `${id}: ${http.method.toUpperCase()} ${http.path} ${route}, and the id ${action} through ` +
      `invoke. Make them agree in agent-writes.ts, or name it in TOOL_ONLY in ${HERE_LIST}.`,
  ];
}

/** What is wrong with where these capabilities say they run; each line names the file to edit. */
function problemsIn(capabilities: readonly Checked[], here = RUNS_HERE): string[] {
  const problems: string[] = [];
  const names = capabilities.map(gateName);
  for (const name of new Set(names.filter((id, i) => names.indexOf(id) !== i))) {
    problems.push(`${name}: two capabilities have this name`);
  }
  for (const capability of capabilities.filter(writes)) {
    const places = placesOf(capability, here);
    if (places.length === 1) {
      problems.push(...doorsDiffer(capability, places[0] === 'here'));
      continue;
    }
    problems.push(
      places.length === 0
        ? `${gateName(capability)}: says nowhere where it runs. If only the home may do it, add ` +
            `it to ${HOME_LIST}. If an agent computer may, add it to RUNS_HERE in ${HERE_LIST}.`
        : `${gateName(capability)}: filed as ${places.join(' and ')}. Keep one, in ${HOME_LIST} ` +
            `or ${HERE_LIST}.`
    );
  }
  return problems;
}

/** What each refusal by id has to rest on: a bar the capability declares, so its path asks it too. */
const DECLARED_BAR: Readonly<Record<string, (read: Checked) => boolean>> = {
  PERSON_ONLY: ({ surfaces: { http } }) => http?.audience === 'person',
  PROGRAM_KEY_REQUIRED: ({ surfaces: { http } }) =>
    http?.callerBar === 'program' || http?.callerBar === 'connector-program',
  CHAT_TOKEN_REQUIRED: ({ surfaces: { http } }) =>
    http?.callerBar === 'agent-shell' || http?.callerBar === 'chat-turn',
  NOT_ON_THIS_SURFACE: ({ id, surfaces: { http } }) =>
    http?.callerBar === 'place' || http?.callerBar === 'mini-app' || OWN_PATH_READS.has(id),
};

/** What is wrong when a read's REST path and its id, which gave `answer`, disagree. */
function readProblem(read: Checked, answer: string): string[] {
  const { method, path } = read.surfaces.http!;
  const route = `${read.id}: ${method.toUpperCase()} ${path}`;
  if (isAgentComputerSealedPath(path.replace(/\{[^}]+\}/g, 'p1'))) {
    return answer === 'ran' ? [`${route} is refused, and the id runs through invoke`] : [];
  }
  if (answer === 'ran' || DECLARED_BAR[answer]?.(read)) return [];
  return [`${route} is served, and the id is refused through invoke (${answer})`];
}

const ALL = composeCapabilityRegistryForDocs().capabilities;
const WRITES = ALL.filter(writes);
const AGENT = { agentPath: '/made-up/scout', displayName: 'Scout', createdAt: '' };

/**
 * The real capability with a handler that only says it ran, and an input that takes anything.
 * Whether a write that runs here also asks a person first is its own tests' to say, so what
 * makes one ask is left out.
 */
function standIn(real: CapabilityDefinition): CapabilityDefinition {
  const fields = Object.keys(capabilityInputObject(real).shape);
  return {
    ...real,
    input: z.object(Object.fromEntries(fields.map((field) => [field, z.any().optional()]))),
    preflight: undefined,
    cancelWindow: undefined,
    escalate: undefined,
    permissionDirectionForInput: undefined,
    tryFirst: undefined,
    asksByDefault: undefined,
    asksWhenAllowedForInput: undefined,
    describeApprovalSubject: undefined,
    describeApprovalChange: undefined,
    invoke: async () => 'ran',
  } as unknown as CapabilityDefinition;
}

const standIns = composeRegistry(
  [...new Set(ALL.map((c) => c.id.split('.')[0]!))].map((name) => ({
    name,
    capabilities: ALL.filter((c) => c.id.startsWith(`${name}.`)).map(standIn),
  })),
  { logger: noopLogger, runningServices: () => new Set(CAPABILITY_SERVICES) }
);

/** The writes only their own path makes, which carry the document's caller (`http.documentActor`). */
const DOCUMENT_WRITES: ReadonlySet<string> = new Set(
  ALL.filter((c) => c.surfaces.http?.documentActor !== undefined).map((c) => c.id)
);

/**
 * Ask the real gate as a live agent: `ran`, or the refusal's reason or code. A document's write is
 * asked as its own path asks it; every other door refuses it to everyone.
 */
async function ask(id: string): Promise<string> {
  try {
    const caller = {
      identity: AGENT,
      agentIdentityPresented: true,
      ...(DOCUMENT_WRITES.has(id) && {
        documentActorPass: mintDocumentActorPass(() => ({}) as never),
      }),
    };
    return (await standIns.invoke(id, {}, caller)) as string;
  } catch (err) {
    const { decision, payload } = err as {
      decision?: { payload?: { reason?: string } };
      payload?: { code?: string };
    };
    return decision?.payload?.reason ?? payload?.code ?? String(err);
  }
}

const startingRole = env.DORKOS_SERVER_ROLE;
beforeAll(() => {
  env.DORKOS_SERVER_ROLE = 'agent-computer';
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});
afterAll(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
  resetPermissionGate();
});

describe('every write capability declares where it runs', () => {
  it('files each one in exactly one place, and its REST path answers as its id does', () => {
    expect(problemsIn(ALL)).toEqual([]);
  });

  it('names only capabilities that exist, by the name the gate knows them by', () => {
    const real = new Set(ALL.map(gateName));
    const named = [
      ...HUB_OWNED_ACTIONS.keys(),
      ...RUNS_HERE.keys(),
      ...TOOL_ONLY.keys(),
      ...HAND_ROUTES.keys(),
      ...AS_AT_HOME.keys(),
      ...WRITES_BY_NAME,
    ];
    expect(named.filter((id) => !real.has(id))).toEqual([]);
  });

  it('reports a write filed nowhere, one listed under another name, and one listed twice', () => {
    const made = (id: `${string}.${string}`, more: Partial<Checked> = {}): Checked => ({
      id,
      tier: 'act',
      surfaces: {},
      ...more,
    });
    expect(problemsIn([made('made_up.write')])).toEqual([
      expect.stringMatching(/^made_up\.write: says nowhere .*hub-owned-actions\.ts.*fixtures\.ts/),
    ]);
    // `session_start` is the listed name. Without it, the capability's own id is on no list.
    expect(problemsIn([made('chat.start_spin_off')])).toHaveLength(1);
    expect(problemsIn([made('chat.start_spin_off', { gateActionId: 'session_start' })])).toEqual(
      []
    );
    expect(problemsIn([made('chat.send'), made('chat.send')])).toEqual([
      'chat.send: two capabilities have this name',
    ]);
    const { http } = ALL.find((c) => c.surfaces.http?.audience === 'person')!.surfaces;
    expect(problemsIn([made('chat.send', { surfaces: { http } })])).toEqual([
      expect.stringContaining('chat.send: filed as own bar and here'),
    ]);
  });
});

describe('a write whose REST path and id are filed apart', () => {
  // No row in `agent-writes.ts` names this path, so an agent is refused there.
  const route = { method: 'post', path: '/api/made-up/{id}/start' } as const;
  const write: Checked = { id: 'made_up.start', tier: 'act', surfaces: { http: route } };
  const filed = new Map([['made_up.start', 'made up']]);

  it('is reported when the id is filed nowhere', () => {
    expect(problemsIn([write])).toEqual([expect.stringMatching(/^made_up\.start: says nowhere/)]);
    // The same when the route is not declared on the capability.
    expect(problemsIn([{ ...write, surfaces: {} }])).toHaveLength(1);
  });

  it('is reported, with its route, when the id runs here and the route is refused', () => {
    expect(problemsIn([write], filed)).toEqual([
      expect.stringMatching(
        /^made_up\.start: POST \/api\/made-up\/\{id\}\/start is refused, and the id runs/
      ),
    ]);
    // With no declared route to compare, the entry has to name the one that does the same job.
    expect(problemsIn([{ ...write, surfaces: {} }], filed)).toEqual([
      expect.stringMatching(/^made_up\.start: runs here and declares no REST path/),
    ]);
  });

  it('is reported, with its route, when the id is the home’s and the route runs', () => {
    const { http } = ALL.find((c) => c.id === 'files.copy')!.surfaces;
    expect(problemsIn([{ id: 'config.update', tier: 'act', surfaces: { http } }])).toEqual([
      expect.stringMatching(/^config\.update: POST .* runs, and the id is refused/),
    ]);
  });
});

describe('the hand route named for a write that runs here', () => {
  it('is a route the server serves, and says why when an agent is refused there', () => {
    const { routes } = JSON.parse(readFileSync(ROUTES, 'utf8')) as { routes: string[] };
    const wrong = [...HAND_ROUTES].flatMap(([id, named]) => {
      if (!named) return [];
      const [route, why] = named;
      if (!routes.includes(route)) return [`${id}: ${route} is not served`];
      const [method, path] = route.split(' ') as [string, string];
      return routeRuns(method, path) === (why === undefined) ? [] : [`${id}: ${route}`];
    });
    expect(wrong).toEqual([]);
  });
});

describe('the gate on an agent computer, asked as a live agent', () => {
  it('answers each write as it is filed', async () => {
    const wrong: string[] = [];
    for (const capability of WRITES) {
      const [place] = placesOf(capability);
      const answer = await ask(capability.id);
      const expected = {
        home: ['permission_blocked'],
        'own bar': ['PERSON_ONLY', 'PROGRAM_KEY_REQUIRED', 'CHAT_TOKEN_REQUIRED'],
        here: ['ran'],
      }[place as 'home' | 'own bar' | 'here'];
      if (!expected.includes(answer)) wrong.push(`${gateName(capability)} (${place}): ${answer}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('a read with a REST path, asked as a live agent', () => {
  const reads = ALL.filter((c) => !writes(c) && c.surfaces.http);

  it('answers by id as its path does, unless a bar both of them ask refuses it', async () => {
    const wrong: string[] = [];
    for (const read of reads) wrong.push(...readProblem(read, await ask(read.id)));
    expect(wrong).toEqual([]);
  });

  it('names only reads that answer on their own path alone', async () => {
    for (const id of OWN_PATH_READS.keys()) {
      expect(reads.map((c) => c.id)).toContain(id);
      expect(await ask(id), id).toBe('NOT_ON_THIS_SURFACE');
    }
  });

  it('is reported when the two disagree, either way round', () => {
    const made = (path: `/api/${string}`): Checked => ({
      id: 'made_up.read',
      tier: 'observe',
      surfaces: { http: { method: 'get', path } },
    });
    expect(readProblem(made('/api/cloud/made-up/{id}'), 'ran')).toEqual([
      expect.stringMatching(/^made_up\.read: GET .* is refused, and the id runs/),
    ]);
    const open = made('/api/made-up/{id}');
    expect(readProblem(open, 'ran')).toEqual([]);
    for (const refusal of ['permission_blocked', ...Object.keys(DECLARED_BAR)]) {
      expect(readProblem(open, refusal)).toEqual([
        expect.stringMatching(/^made_up\.read: GET .* is served, and the id is refused/),
      ]);
    }
  });
});

describe('relay’s writes, by id', () => {
  // The owner bar reads the login setting: a throwaway config, login off.
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-write-capabilities-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  // Read from the registry, so a relay write added later is held to it too.
  it('an agent computer can’t run a relay write by id', async () => {
    const registry = composeCapabilityRegistryForDocs();
    const app = new Hono<ApiEnv>();
    app.route('/', createCapabilitiesInvokeRoutes(registry));
    const headers = { 'x-dorkos-agent': 'made-up-token' };
    const relayWrites = registry.capabilities.filter(
      ({ id, tier }) => id.startsWith('relay.') && tier !== 'observe'
    );
    expect(relayWrites.length).toBeGreaterThan(9);
    const open: string[] = [];
    for (const { id } of relayWrites) {
      const refusal: unknown = await registry.invoke(id, {}).catch((err) => err);
      const res = await app.request(
        `/${id}/invoke`,
        { method: 'POST', headers },
        { incoming: { headers, socket: { remoteAddress: '127.0.0.1' } } }
      );
      if (!(refusal instanceof CapabilityGateRefusal) || res.status !== 403) open.push(id);
    }
    // `relay.notify_user`: it sends a message and changes no connection. The chat's own
    // permission to start conversations still decides. A new relay write fails here until
    // someone decides on it.
    expect(open).toEqual(['relay.notify_user']);
  });
});

describe('a write asked for from an agent computer', () => {
  /** The writes an agent is offered over the wire: the in-session server's. */
  const offered = WRITES.filter((c) => c.surfaces.mcp?.servers.includes('in-session'));

  // Each hold is asked with nothing it can read, so every registered one holds.
  const unread = (): never => {
    throw new Error('not wired');
  };
  beforeAll(() => {
    registerRoomWriteHolds({ rooms: unread });
    registerNotifyUserHold(unread);
  });

  /** The writes decided as at the home on a computer someone else linked, by what input rules say. */
  const asAtHome = (held: boolean) =>
    offered
      .map((c) => gateViewOf(c))
      .filter(
        (view) =>
          wireRuleOf(view, { ownerLinked: false }, { heldByInput: () => held }).kind === 'as-local'
      )
      .map((view) => view.id)
      .sort();

  it('has a written answer: refused, a card, or as at the home with why', () => {
    expect(asAtHome(false)).toEqual([...AS_AT_HOME.keys()].sort());
  });

  it('stands a card on a computer someone else linked when its input rule holds it', () => {
    const others = [...AS_AT_HOME.keys()].filter((id) => !DECIDED_BY_INPUT.includes(id));
    expect(asAtHome(true)).toEqual(others.sort());
  });

  it('names every write whose input decides whether it asks', () => {
    const input = { title: 'made up', members: 'made up', content: 'made up' };
    const held = ALL.map(gateName).filter((id) => markedHoldByInput(id, { input }) !== undefined);
    expect(held.sort()).toEqual([...DECIDED_BY_INPUT].sort());
  });
});
