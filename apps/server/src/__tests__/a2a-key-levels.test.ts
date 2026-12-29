/**
 * A key's level on A2A (spec `send-to-an-agent` §7.1, §9.6, §11.1, DOR-5324):
 * a turn started on either endpoint is held to the level its key has, a key
 * below Act cancels only the tasks it started, a cancel is taken while a run
 * is still starting, and an agent computer takes neither call. Real SQLite, run record, registry, chain and credential check.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { agentSends } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { env } from '../env.js';
import { honoGroupListener } from '../http/__tests__/hono-group-listener.js';
import { keyUser } from '../lib/program-reach/__tests__/program-fixture.js';
import { createA2aRoutes } from '../routes/a2a.js';
import type { RequestUser } from '../services/core/auth/session-gate.js';
import { composeRegistry } from '../services/core/capabilities/index.js';
import { initConfigManager } from '../services/core/config-manager.js';
import { runDoorCapabilities, setRunStreamDeps } from '../services/runs/sends/run-doors.js';
import { agentSendDomain } from '../services/runs/sends/send-capability.js';
import { holdRun, releaseRun } from '../services/session/turn-port/facts.js';
import {
  AGENT,
  ceilingOf,
  runRow,
  sendWorld,
  type SendWorld,
} from '../services/runs/sends/__tests__/send-fixture.js';

const SHARED_KEY = 'a2a-key-levels-key';
const envOf = env as { MCP_API_KEY: string | undefined; DORKOS_SERVER_ROLE: string };
const { MCP_API_KEY: keyBefore, DORKOS_SERVER_ROLE: roleBefore } = envOf;
/** What a caller reads for a refusal the gate made: the reason stays in the log. */
const REFUSED = 'DorkOS could not answer that. Try again later.';
const ENDPOINTS = ['/a2a', `/a2a/agents/${AGENT}`];

const held: string[] = [];
const site = swappableServer();
let home: string;
let world: SendWorld;
/** The key the next call signs in with. */
let keyId: string;

const levelled = (id: string, name: keyof typeof PROGRAM_LEVELS) => ({
  id,
  row: { reach: 'all' as const, levelJson: JSON.stringify(PROGRAM_LEVELS[name]) },
});

async function rpc(path: string, method: string, params: unknown) {
  const { port } = site.server.address() as AddressInfo;
  const res = await fetch(`http://localhost:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SHARED_KEY}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()) as {
    result?: { id: string; status: { state: string } };
    error?: { code: number; message: string };
  };
}

/** Send as `key`; on the fleet endpoint the message names its agent. */
function send(key: string, path: string, messageId: string) {
  keyId = key;
  return rpc(path, 'message/send', {
    message: {
      kind: 'message',
      role: 'user',
      messageId,
      parts: [{ kind: 'text', text: 'Draft the release notes.' }],
      metadata: { agentId: AGENT },
    },
    configuration: { blocking: false },
  });
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-a2a-key-levels-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  envOf.MCP_API_KEY = SHARED_KEY;
  world = sendWorld([
    { id: 'key-none', row: { reach: 'all' } },
    levelled('key-ask', 'Ask first'),
    levelled('key-act', 'Act'),
    levelled('key-full', 'Full autonomy'),
  ]);
  setRunStreamDeps(world.deps);
  const registry = composeRegistry(
    [agentSendDomain, { name: 'runs', capabilities: runDoorCapabilities }],
    { logger: noopLogger, directSendDeps: world.deps }
  );
  site.mount(
    honoGroupListener(
      {
        path: '/',
        routes: createA2aRoutes({
          meshCore: {
            list: () => [
              { id: AGENT, name: 'Owl', description: 'Drafts things.', capabilities: [] },
            ],
          } as never,
          registry: () => registry,
          baseUrl: 'http://localhost:4242',
          version: '0.1.0',
        }),
      },
      {
        before: async (c, next) => {
          c.set('user', keyUser(keyId) as RequestUser);
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  for (const runId of held.splice(0)) releaseRun(runId);
  envOf.MCP_API_KEY = keyBefore;
  envOf.DORKOS_SERVER_ROLE = roleBefore;
  setRunStreamDeps(undefined);
});

describe('a key’s level on A2A', () => {
  it.each([
    ['key-none', { ...PROGRAM_LEVELS['Read only'], byKey: true }],
    ['key-ask', { ...PROGRAM_LEVELS['Ask first'], byKey: true }],
    ['key-act', { ...PROGRAM_LEVELS.Act, byKey: true }],
    ['key-full', PROGRAM_LEVELS['Full autonomy']],
  ])('holds the turn %s starts to its level, on both endpoints', async (key, level) => {
    for (const [index, path] of ENDPOINTS.entries()) {
      const { result, error } = await send(key, path, `m-${index}`);
      expect(error).toBeUndefined();
      expect(ceilingOf(world, result!.id)).toEqual(level);
    }
  });

  it('lets a key below Act cancel only the tasks it started', async () => {
    const theirs = (await send('key-full', ENDPOINTS[1]!, 'm-theirs')).result!.id;
    const own = (await send('key-ask', ENDPOINTS[1]!, 'm-own')).result!.id;
    for (const key of ['key-none', 'key-ask']) {
      for (const path of ENDPOINTS) {
        keyId = key;
        const { error } = await rpc(path, 'tasks/cancel', { id: theirs });
        expect(error?.message).toContain('can stop only runs it started');
      }
    }
    expect(runRow(world.db, theirs).status).toBe('queued');

    keyId = 'key-ask';
    expect((await rpc('/a2a', 'tasks/cancel', { id: own })).result?.status.state).toBe('canceled');
    keyId = 'key-act';
    expect((await rpc('/a2a', 'tasks/cancel', { id: theirs })).result?.status.state).toBe(
      'canceled'
    );
  });

  it('accepts a cancel of a run still starting, and stops it once it has started', async () => {
    const id = (await send('key-ask', ENDPOINTS[1]!, 'm-starting')).result!.id;
    const { store: runs } = world.record;
    holdRun(id);
    held.push(id);
    runs.move(runs.get(id)!, 'starting', runs.lease());
    const { result, error } = await rpc('/a2a', 'tasks/cancel', { id });
    expect(error).toBeUndefined();
    expect(result!.status.state).not.toBe('canceled');
    expect(runs.get(id)?.endingDetail.stopRequests).toHaveLength(1);
  });

  it('starts and stops nothing on an agent computer', async () => {
    const task = (await send('key-full', ENDPOINTS[1]!, 'm-before')).result!.id;
    envOf.DORKOS_SERVER_ROLE = 'agent-computer';
    for (const [index, path] of ENDPOINTS.entries()) {
      const sent = await send('key-full', path, `m-after-${index}`);
      const cancelled = await rpc(path, 'tasks/cancel', { id: task });
      expect([sent.error?.message, cancelled.error?.message]).toEqual([REFUSED, REFUSED]);
    }
    expect(world.db.select().from(agentSends).all()).toHaveLength(1);
    expect(runRow(world.db, task).status).toBe('queued');
  });
});
