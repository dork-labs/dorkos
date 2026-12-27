import { describe, it, expect, vi, beforeEach } from 'vitest';

// The chain these routes run behind reads config per request.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { noopLogger } from '@dorkos/shared/logger';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { terminalDomain } from '../../services/core/runtime-doors/terminal/terminal-capabilities.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { terminalDoors } from '../../startup/steps/capability-wiring/route-door-deps.js';
import {
  TerminalManager,
  type PtyLike,
  type SpawnPtyOptions,
} from '../../services/terminal/index.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

/**
 * Terminal REST route tests. The routes are the auth-gated entry point that
 * mints PTY ids, so their validation + error mapping is covered: bad body 400,
 * boundary-escape cwd 403, over-cap 429, happy 201, and teardown 204.
 */

/** Minimal mock PTY so the routes never spawn a real shell. */
function mockSpawn(_opts: SpawnPtyOptions): PtyLike {
  return {
    pid: 1,
    onData() {},
    onExit() {},
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
  };
}

describe('terminal routes', () => {
  let boundary: string;
  let manager: TerminalManager;

  beforeEach(() => {
    boundary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'term-route-')));
    manager = new TerminalManager({
      spawn: mockSpawn,
      boundary,
      idleTimeoutMs: 60_000,
      maxTerminals: 1,
    });
    // `terminal.create` and `terminal.close`, on the capability mount (DOR-4978).
    fixtureTarget.mount(
      honoGroupListener([
        capabilityGroup(terminalDomain, { terminalDoorDeps: terminalDoors(manager) }),
      ])
    );
  });

  it('returns 400 for a missing/invalid body', async () => {
    for (const body of [{}, { cwd: '' }, { cwd: boundary, size: { cols: 0, rows: 1 } }]) {
      const res = await request(fixtureServer).post('/api/terminal').send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.issues).toBeDefined();
    }
  });

  it('keeps an unexpected error’s own words out of the answer', async () => {
    const marker = 'made-up-private-marker';
    vi.spyOn(manager, 'create').mockRejectedValueOnce(new Error(marker));
    const res = await request(fixtureServer).post('/api/terminal').send({ cwd: boundary });
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('internal_error');
    expect(res.text).not.toContain(marker);
  });

  it('returns 403 when cwd escapes the boundary', async () => {
    const res = await request(fixtureServer).post('/api/terminal').send({ cwd: '/etc' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });

  it('returns 201 with an id for a valid cwd', async () => {
    const res = await request(fixtureServer).post('/api/terminal').send({ cwd: boundary });
    expect(res.status).toBe(201);
    expect(typeof res.body.id).toBe('string');
  });

  it('returns 429 once the concurrency cap is reached', async () => {
    await request(fixtureServer).post('/api/terminal').send({ cwd: boundary }).expect(201);
    const res = await request(fixtureServer).post('/api/terminal').send({ cwd: boundary });
    expect(res.status).toBe(429);
    expect(res.type).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'terminal_limit',
      detail: 'Too many terminals are open. Close one, then try again.',
    });
  });

  it('returns 204 on teardown (idempotent)', async () => {
    const created = await request(fixtureServer).post('/api/terminal').send({ cwd: boundary });
    const id = created.body.id as string;
    await request(fixtureServer).delete(`/api/terminal/${id}`).expect(204);
    // It is gone: a new one fits under the cap of one again.
    await request(fixtureServer).post('/api/terminal').send({ cwd: boundary }).expect(201);
    // Deleting an unknown id is still a clean 204 (idempotent).
    await request(fixtureServer).delete('/api/terminal/nonexistent').expect(204);
  });

  it('opens nothing for a door that can’t tie the terminal to its credential', async () => {
    const create = vi.spyOn(manager, 'create');
    const deps = { terminalDoorDeps: terminalDoors(manager) };
    const registry = composeRegistry([terminalDomain], { logger: noopLogger, ...deps });
    await expect(registry.invoke('terminal.create', { cwd: boundary })).rejects.toMatchObject({
      payload: { code: 'TERMINAL_NOT_HERE' },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('unties a terminal from its credential once it is torn down', async () => {
    const untie = vi.fn();
    const credentialLifetime = { closeWith: () => untie };
    const create = terminalDomain.capabilities.find(({ id }) => id === 'terminal.create')!;
    const opened = await create.invoke(
      { terminalDoorDeps: terminalDoors(manager) } as never,
      {
        cwd: boundary,
      },
      { request: { callerFacts: { credentialLifetime } } } as never
    );
    expect(untie).not.toHaveBeenCalled();
    manager.destroy((opened as { id: string }).id);
    expect(untie).toHaveBeenCalledOnce();
  });
});
