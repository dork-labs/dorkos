/**
 * Forking a Shape through both of its doors (DOR-4978): `POST
 * /api/shapes/{name}/fork` and `POST /api/capabilities/shapes.fork/invoke`.
 * Each refuses alike, in the hand route's words and order, and a failure the
 * route does not know leaves only its class in the log. `shapes.test.ts` has
 * the fork itself.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { logger } from '../../lib/logger.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { shapeListDomain } from '../../services/shapes/shape-list-capability.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const home = mkdtempSync(path.join(tmpdir(), 'shapes-fork-doors-'));
const getActiveShape = vi.fn<() => string | null>(() => null);
const deps = {
  shapeListDeps: {
    dorkHome: home,
    activeShape: () => null,
    applyDeps: {} as never,
    forkDeps: { dorkHome: home, logger: noopLogger, getActiveShape },
  },
};
const server = listeningServer(
  honoGroupListener([
    capabilityGroup(shapeListDomain, deps),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(
        composeRegistry([shapeListDomain], { logger: noopLogger, ...deps })
      ),
    },
  ])
);

beforeAll(() => {
  initConfigManager(home);
  const root = path.join(home, 'shapes', 'made-up-shape', '.dork');
  mkdirSync(root, { recursive: true });
  writeFileSync(
    path.join(root, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'made-up-shape',
      version: '1.0.0',
      type: 'shape',
      description: 'A made-up Shape.',
    })
  );
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

/** Fork through one door, with the source name where that door takes it. */
const doors = {
  rest: (name: string, body: object) =>
    request(server)
      .post(`/api/shapes/${encodeURIComponent(name)}/fork`)
      .send(body),
  invoke: (name: string, body: object) =>
    request(server)
      .post('/api/capabilities/shapes.fork/invoke')
      .send({ ...body, name }),
};

const notAName = (name: string) =>
  `'${name}' isn’t a Shape name. Use lowercase letters, digits and dashes.`;
const long = `Not-${'a'.repeat(90)}`;

describe.each(['rest', 'invoke'] as const)('forking a Shape through %s', (door) => {
  it.each([
    ['a source name that is not one', '../secret', {}, 400, notAName('../secret')],
    ['the source name first, before a bad body', 'No', { as: 7 }, 400, notAName('No')],
    ['a target name that is not one, whole', 'ghost', { as: long }, 400, notAName(long)],
    ['a Shape that is not here', 'ghost', {}, 404, "No Shape called 'ghost' is installed."],
    [
      'its own name',
      'made-up-shape',
      { as: 'made-up-shape' },
      409,
      'That name is taken or matches the source Shape. Pick another name.',
    ],
  ])('refuses %s', async (_what, name, body, status, detail) => {
    const res = await doors[door](name, body);
    expect([res.status, res.body.detail]).toEqual([status, detail]);
    expect(res.body).not.toHaveProperty('issues');
    expect(readdirSync(path.join(home, 'shapes'))).toEqual(['made-up-shape']);
  });

  it('names the field of a body that fails its check', async () => {
    const res = await doors[door]('made-up-shape', { captureCurrent: 'yes' });
    expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
    expect(Object.keys(res.body.issues.fieldErrors)).toEqual(['captureCurrent']);
  });

  it('answers an unexpected failure plainly, and logs none of its words', async () => {
    const marker = 'MARKER-/made-up/home/path';
    getActiveShape.mockImplementationOnce(() => {
      throw new TypeError(marker);
    });
    const calls = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => logger as never)
    );

    const res = await doors[door]('made-up-shape', { as: 'copy', captureCurrent: true });

    expect([res.status, res.body.code, res.body.detail]).toEqual([
      500,
      'internal_error',
      'DorkOS hit an error. It’s in the server log.',
    ]);
    const logged = calls.flatMap((spy) => spy.mock.calls);
    expect(logged).toContainEqual([
      '[Shapes] fork failed',
      { capability: 'shapes.fork', error: 'TypeError' },
    ]);
    // `inspect` reaches an Error's message, which JSON drops.
    const { inspect } = await import('node:util');
    expect(inspect(logged, { depth: 8 })).not.toContain(marker);
  });
});

it('forks with every default when the request has no body', async () => {
  const res = await request(server).post('/api/shapes/made-up-shape/fork');
  expect([res.status, res.body.name]).toEqual([201, 'made-up-shape-fork']);
  rmSync(path.join(home, 'shapes', 'made-up-shape-fork'), { recursive: true });
});
