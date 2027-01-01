/**
 * W9 (DOR-5296): a `/compact` is not a new origin, so it starts under exactly
 * the ceiling and marks its caller's typed message would: the network hold
 * (DOR-3037), a marked agent's carried marks (DOR-3644) and the Direct chat
 * bound (DOR-3088), all from `httpLaunchOf`. A click on an agent's widget is
 * held the same way, on its own path and on `/invoke`.
 *
 * Driven through the real session routes on the real `/api` chain, with the
 * real runtime registry over a runtime double. The turn port is the edge: it
 * records the start each route hands it, so the two routes' starts compare.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { initBoundary } from '../../lib/boundary.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../services/core/turn-power/live-outsider-turns.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { setProtectedAccountRoots } from '../../services/core/protected-paths/protected-path-roots.js';
import { wakeSavedBy } from '../../services/runs/__tests__/wake-harness.js';
import { createSessionRoutes } from '../sessions.js';
import { chatDoorGroup } from './chat-read-routes.js';

const SESSION_ID = '00000000-0000-4000-8000-0000000052c1';
const target = swappableServer();

let root: string;
let agentHome: string;
let otherHome: string;
/** The folder the chat stands in, as its runtime records it. */
let chatFolder: string;
let inner: FakeAgentRuntime;
/** The start each route handed the turn port, in order. */
let starts: StartTurnInput[];

/** The turn port: it records each start and hands it over at once. */
const turns = {
  handOver: async (input: StartTurnInput) => {
    starts.push(input);
    return { kind: 'handed' as const, runId: `run-${starts.length}` };
  },
  port: () => undefined,
};

/** The session routes on the real chain; the `x-test-*` headers name the caller. */
function app() {
  return target.mount(
    honoGroupListener(
      [{ path: '/api/sessions', routes: createSessionRoutes({ turns }) }, chatDoorGroup()],
      {
        before: async (c, next) => {
          if (c.req.header('x-test-via') === 'lan') markIngress(c.env.incoming, 'lan');
          if (c.req.header('x-test-agent') === '1') {
            c.set('agentIdentity', {
              agentPath: agentHome,
              displayName: 'Made-up agent',
              createdAt: '2026-12-01T00:00:00.000Z',
            });
          }
          const key = c.req.header('x-test-key');
          if (key !== undefined) c.set('user', keyUser(key));
          await next();
        },
      }
    )
  );
}

/** Who sends: the headers that make the chain see that caller. */
type Caller = Record<string, string>;
const FROM_NETWORK: Caller = { 'x-test-via': 'lan' };
const AN_AGENT: Caller = { 'x-test-agent': '1', 'x-dorkos-agent': 'made-up-token' };

/** A key its owner set to Full autonomy, one whose words the owner trusts too, and one at Act. */
const A_KEY: Caller = { 'x-test-key': 'key-full' };
const A_TRUSTED_KEY: Caller = { 'x-test-key': 'key-trusted' };
const A_KEY_AT_ACT: Caller = { 'x-test-key': 'key-act' };
const FULL = PROGRAM_LEVELS['Full autonomy'];

/** Send a typed message and a `/compact` as `caller`, and return both starts. */
async function bothStarts(
  caller: Caller
): Promise<{ words: StartTurnInput; intent: StartTurnInput }> {
  const words = await request(app())
    .post(`/api/sessions/${SESSION_ID}/messages`)
    .set(caller)
    .send({ content: 'Hello', create: true, cwd: agentHome });
  expect(words.status).toBe(202);
  const intent = await request(app())
    .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
    .set(caller)
    .send({});
  expect(intent.status).toBe(202);
  expect(starts).toHaveLength(2);
  return { words: starts[0]!, intent: starts[1]! };
}

/** Click a widget as `caller`, on its own path or on `/invoke`: the answer and any turn it saved. */
async function clickAnswer(caller: Caller, door: 'path' | 'invoke', cwd?: string) {
  const click = { actionId: 'approve', label: 'Approve', ...(cwd !== undefined && { cwd }) };
  const [url, body] =
    door === 'path'
      ? [`/api/sessions/${SESSION_ID}/ui-action`, click]
      : ['/api/capabilities/sessions.send_widget_action/invoke', { id: SESSION_ID, click }];
  let answer: { status: number; body: Record<string, unknown> } | undefined;
  const wake = await wakeSavedBy(async () => {
    answer = await request(app()).post(url).set(caller).send(body);
  });
  return { status: answer!.status, body: answer!.body, start: wake?.start };
}

/** Click a widget as `caller`, and return the turn it saved. */
async function clickStart(caller: Caller, door: 'path' | 'invoke' = 'path') {
  const { status, start } = await clickAnswer(caller, door);
  expect(status).toBe(door === 'path' ? 202 : 200);
  return start!;
}

/** Give the agent a running turn that read outside words. */
function markTheAgent(): void {
  void countWhileRunning(
    { forAgent: agentHome },
    { outsider: true },
    (async function* () {
      await new Promise(() => undefined);
    })()
  ).next();
}

/** What a start runs under: who launched it, its ceiling and marks, its origin and tier. */
function trustOf(start: StartTurnInput) {
  return {
    launcher: start.launcher,
    permissionCeiling: start.permissionCeiling,
    carriedMarks: start.carriedMarks,
    origin: start.origin,
    tier: start.tier,
  };
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'compact-launch-')));
  agentHome = join(root, 'agent');
  otherHome = join(root, 'other-agent');
  await mkdir(agentHome);
  await mkdir(otherHome);
  await initBoundary(root);
  // As boot does: until then the place rule can check no folder, and refuses them all.
  setProtectedAccountRoots(() => []);
  // The chain's host guard reads the config, as boot wires it.
  initConfigManager(join(root, 'dork'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  starts = [];
  inner = new FakeAgentRuntime('compact-launch-demo');
  inner.hasSession.mockReturnValue(true);
  inner.getInternalSessionId.mockReturnValue(undefined);
  inner.getLockInfo.mockReturnValue(null);
  chatFolder = root;
  Object.assign(inner, { getSessionCwd: () => chatFolder });
  runtimeRegistry.setDb(createTestDb());
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  registerTestHomes([agentHome, otherHome]);
  const level = { reach: 'all' as const, levelJson: JSON.stringify(FULL) };
  installPrograms([
    { id: 'key-full', row: level },
    { id: 'key-act', row: { ...level, levelJson: JSON.stringify(PROGRAM_LEVELS.Act) } },
    { id: 'key-trusted', row: { ...level, wordsTrusted: true } },
  ]);
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
});

afterEach(() => {
  clearTestHomes();
  installProgramReach(null);
  resetLiveOutsiderTurns();
  resetSessionVisibility();
  vi.restoreAllMocks();
});

describe('a /compact sent to the route', () => {
  it('from the network runs at the runtime’s default at most, as a message would', async () => {
    const { intent } = await bothStarts(FROM_NETWORK);
    // With no person's session it is a caller DorkOS cannot name: the lowest level too (DOR-5325).
    expect(intent.permissionCeiling).toEqual([
      'runtime-default',
      { asks: 'always', reach: 'read', byKey: true },
    ]);
  });

  it('from a marked agent carries that agent’s marks', async () => {
    markTheAgent();
    const { intent } = await bothStarts(AN_AGENT);
    expect(intent.carriedMarks).toEqual({ outsider: true });
    expect(intent.launcher).toEqual({ kind: 'agent', agentPath: agentHome });
  });

  it.each([
    ['at this computer', {}],
    ['from the network', FROM_NETWORK],
    ['from an agent', AN_AGENT],
  ])('%s starts under exactly what the same caller’s typed message does', async (_name, caller) => {
    const { words, intent } = await bothStarts(caller);
    expect(trustOf(intent)).toEqual(trustOf(words));
  });
});

describe.each(['path', 'invoke'] as const)('a click on a widget, by %s', (door) => {
  it('from a key below Full autonomy is refused, and so is a /compact', async () => {
    const click = await clickAnswer(A_KEY_AT_ACT, door);
    const [url, body] =
      door === 'path'
        ? [`/api/sessions/${SESSION_ID}/command-intents/compact`, {}]
        : [
            '/api/capabilities/sessions.run_command_intent/invoke',
            { id: SESSION_ID, intent: 'compact' },
          ];
    const compact = await request(app()).post(url).set(A_KEY_AT_ACT).send(body);
    for (const { status, body: said } of [click, compact]) {
      expect([status, said.detail]).toEqual([403, expect.stringContaining('needs Full autonomy')]);
    }
    expect([click.start, starts]).toEqual([undefined, []]);
  });

  it('from a key runs at the level its owner set, marked as outside words', async () => {
    const start = await clickStart(A_KEY, door);
    expect(start.permissionCeiling).toEqual(FULL);
    expect(start.carriedMarks).toEqual({ outsider: true });
  });

  it('from a key whose words its owner trusts runs at that level, unmarked', async () => {
    const start = await clickStart(A_TRUSTED_KEY, door);
    expect(start.permissionCeiling).toEqual(FULL);
    expect(start.carriedMarks).toBeUndefined();
  });

  it('from a marked agent carries that agent’s marks', async () => {
    markTheAgent();
    const start = await clickStart(AN_AGENT, door);
    expect(start.carriedMarks).toEqual({ outsider: true });
  });

  it.each([
    ['at this computer', {}],
    ['from the network', FROM_NETWORK],
    ['from an agent', AN_AGENT],
    ['from a key', A_KEY],
  ])('%s is held as the same caller’s typed message is', async (_name, caller) => {
    const { words } = await bothStarts(caller);
    const { permissionCeiling, carriedMarks, origin, tier } = trustOf(words);
    expect(trustOf((await clickStart(caller, door)) as StartTurnInput)).toMatchObject({
      permissionCeiling,
      carriedMarks,
      origin,
      tier,
    });
  });
});

describe.each(['path', 'invoke'] as const)(
  'where a click on a widget may start work, by %s',
  (door) => {
    const NOT_OWN = { status: 403, body: { code: 'desk_not_own' }, start: undefined };
    const PROTECTED = { status: 403, body: { code: 'protected_folder' }, start: undefined };

    it('is not another agent’s chat', async () => {
      chatFolder = otherHome;
      expect(await clickAnswer(AN_AGENT, door)).toMatchObject(NOT_OWN);
    });

    it('is not a chat in a protected folder', async () => {
      chatFolder = homedir();
      expect(await clickAnswer(AN_AGENT, door)).toMatchObject(PROTECTED);
    });

    it('is not another agent’s folder named with the click, even in its own chat', async () => {
      chatFolder = agentHome;
      expect(await clickAnswer(AN_AGENT, door, otherHome)).toMatchObject(NOT_OWN);
    });

    it('is not a protected folder named with the click', async () => {
      chatFolder = agentHome;
      expect(await clickAnswer(AN_AGENT, door, homedir())).toMatchObject(PROTECTED);
      expect(await clickAnswer(A_KEY, door, homedir())).toMatchObject(PROTECTED);
    });

    it('is not an agent’s chat, for a caller DorkOS cannot name', async () => {
      chatFolder = agentHome;
      expect(await clickAnswer(FROM_NETWORK, door)).toMatchObject(NOT_OWN);
    });

    it('is an agent’s own chat and folder', async () => {
      chatFolder = agentHome;
      expect((await clickAnswer(AN_AGENT, door, agentHome)).start?.cwd).toBe(agentHome);
    });

    it('is any chat and folder, for the person', async () => {
      chatFolder = otherHome;
      expect((await clickAnswer({}, door)).start).toBeDefined();
      expect((await clickAnswer({}, door, agentHome)).start?.cwd).toBe(agentHome);
    });
  }
);

describe('a /compact sent before the turn port is wired (Security S2)', () => {
  it('is refused as still starting, and nothing runs it', async () => {
    const bare = target.mount(
      honoGroupListener([
        { path: '/api/sessions', routes: createSessionRoutes({}) },
        chatDoorGroup(),
      ])
    );

    const res = await request(bare)
      .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
      .send({});

    expect(res.status).toBe(503);
    expect(res.body.detail).toBe('DorkOS is still starting. Try again in a moment.');
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });
});
