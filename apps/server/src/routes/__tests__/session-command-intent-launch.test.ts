/**
 * W9 (DOR-5296): a `/compact` is not a new origin, so it starts under exactly
 * the ceiling and marks its caller's typed message would: the network hold
 * (DOR-3037), a marked agent's carried marks (DOR-3644) and the Direct chat
 * bound (DOR-3088), all from `httpLaunchOf`.
 *
 * Driven through the real session routes on the real `/api` chain, with the
 * real runtime registry over a runtime double. The turn port is the edge: it
 * records the start each route hands it, so the two routes' starts compare.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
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
import { createSessionRoutes } from '../sessions.js';

const SESSION_ID = '00000000-0000-4000-8000-0000000052c1';
const target = swappableServer();

let root: string;
let agentHome: string;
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

/** The session routes on the real chain; `x-test-via` and `x-test-agent` name the caller. */
function app() {
  return target.mount(
    honoGroupListener(
      { path: '/api/sessions', routes: createSessionRoutes({ turns }) },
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
  await mkdir(agentHome);
  await initBoundary(root);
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
  runtimeRegistry.setDb(createTestDb());
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  registerTestHomes([agentHome]);
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
});

afterEach(() => {
  clearTestHomes();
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
      { asks: 'always', reach: 'read' },
    ]);
  });

  it('from a marked agent carries that agent’s marks', async () => {
    void countWhileRunning(
      { forAgent: agentHome },
      { outsider: true },
      (async function* () {
        await new Promise(() => undefined);
      })()
    ).next();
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

describe('a /compact sent before the turn port is wired (Security S2)', () => {
  it('is refused as still starting, and nothing runs it', async () => {
    const bare = target.mount(
      honoGroupListener({ path: '/api/sessions', routes: createSessionRoutes({}) })
    );

    const res = await request(bare)
      .post(`/api/sessions/${SESSION_ID}/command-intents/compact`)
      .send({});

    expect(res.status).toBe(503);
    expect(res.body.detail).toBe('DorkOS is still starting. Try again in a moment.');
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });
});
