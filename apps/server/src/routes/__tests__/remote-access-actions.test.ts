/**
 * Starting managed setup and choosing a mode on the capability mount (DOR-4978): the answers the
 * hand routes gave, the same on the REST path and on `POST /api/capabilities/{id}/invoke`. Who may
 * call them is `front-door-bar.test.ts`; the hold is `remote-access-step-up.test.ts`. Here: the
 * login refusal, the coordinator's refusals in their own codes and sentences, the `400`, and what
 * `off` does. No owner account exists, so "Confirm it's you" runs the call at once, as before.
 *
 * Real auth over a test database and a real config file, no mocks of our own.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { RemoteAccessReport } from '@dorkos/shared/types';

import type { ApiEnv } from '../../http/api-chain.js';
import { initAuth } from '../../services/core/auth/index.js';
import { EXPOSURE_REQUIRES_LOGIN_MESSAGE } from '../../services/core/auth/exposure-guard.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createRemoteAccessDomains } from '../../services/core/remote/reads/remote-access-report-capability.js';
import { FRONT_DOOR_TOOL_REFUSALS } from '../../services/core/remote/doors/front-door-refusals.js';
import type { CoordinatorResult } from '../../services/core/remote/managed-remote-refusals.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const REPORT: RemoteAccessReport = {
  mode: 'off',
  state: 'off',
  alwaysAvailable: false,
  cloudStale: false,
  availability: 'available',
  enrolment: { status: 'none' },
};
const OK: CoordinatorResult = { ok: true };
const coordinator = {
  report: vi.fn(async () => REPORT),
  startEnrolment: vi.fn(async (): Promise<CoordinatorResult> => OK),
  selectMode: vi.fn(async (): Promise<CoordinatorResult> => OK),
  withdraw: vi.fn(async () => undefined),
  close: vi.fn(),
};
const host = { canExpose: vi.fn(() => true), stopOwnTunnel: vi.fn(async () => undefined) };
const [domain] = createRemoteAccessDomains(
  coordinator.report,
  async () => coordinator,
  () => host
);
const registry = composeRegistry([domain], { logger: noopLogger });

let home: string;

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-remote-access-actions-')));
  initConfigManager(home);
  initAuth(createTestDb(), home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  vi.clearAllMocks();
  configManager.set('auth', { enabled: false });
  host.canExpose.mockReturnValue(true);
  coordinator.startEnrolment.mockResolvedValue(OK);
  coordinator.selectMode.mockResolvedValue(OK);
});

/** The mount and `/invoke`, with no chain in front. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route(
    '/',
    createCapabilityHttpRoutes({ registry: () => registry, capabilities: domain.capabilities })
  );
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return router;
}

/** One POST from the app at this computer. */
async function post(url: string, body?: unknown) {
  const incoming = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } };
  const res = await app().request(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { incoming }
  );
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** The REST path's answer and `/invoke`'s. */
async function bothDoors(id: string, rest: string, body: unknown) {
  return [await post(rest, body), await post(`/api/capabilities/${id}/invoke`, body)];
}

const START = ['remote-access.start_setup', '/api/remote-access/enrolment', {}] as const;
const MANAGED = [
  'remote-access.select_mode',
  '/api/remote-access/mode',
  { mode: 'managed' },
] as const;

describe('a managed change with no real login', () => {
  it.each([START, MANAGED])(
    '%s is refused with the code that leads to owner setup',
    async (...call) => {
      host.canExpose.mockReturnValue(false);
      const refused = {
        status: 409,
        body: expect.objectContaining({
          code: 'auth_required_for_exposure',
          detail: EXPOSURE_REQUIRES_LOGIN_MESSAGE,
        }),
      };
      expect(await bothDoors(...call)).toEqual([refused, refused]);
      expect(coordinator.startEnrolment).not.toHaveBeenCalled();
      expect(coordinator.selectMode).not.toHaveBeenCalled();
    }
  );

  it('keeps the exposure guard’s own sentence', () => {
    expect(FRONT_DOOR_TOOL_REFUSALS.REMOTE_ACCESS_NEEDS_LOGIN.detail).toBe(
      EXPOSURE_REQUIRES_LOGIN_MESSAGE
    );
  });
});

describe('the coordinator’s refusals, each in its own code and sentence', () => {
  const REFUSALS = [
    [
      'MANAGED_REMOTE_UNAVAILABLE',
      'DorkOS remote access is not available on this computer right now.',
      409,
      'remote_access_unavailable',
    ],
    [
      'MANAGED_REMOTE_UNAVAILABLE',
      'Setup was cancelled before Cloud answered.',
      409,
      'remote_access_unavailable',
    ],
    [
      'MANAGED_REMOTE_UNAVAILABLE',
      'This account cannot use DorkOS remote access.',
      409,
      'remote_access_unavailable',
    ],
    [
      'MANAGED_REMOTE_ALREADY_SET_UP',
      'Remote access is already set up. Turn it off first to set it up again.',
      409,
      'remote_access_already_set_up',
    ],
    [
      'MANAGED_REMOTE_ALREADY_SET_UP',
      'DorkOS Cloud already has this computer. Withdraw it, then set it up again.',
      409,
      'remote_access_already_set_up',
    ],
    ['MANAGED_REMOTE_NOT_SET_UP', 'Set up remote access first.', 409, 'remote_access_not_set_up'],
    [
      'MANAGED_REMOTE_SETUP_FAILED',
      'DorkOS Cloud could not start setup. Try again.',
      502,
      'upstream_unavailable',
    ],
  ] as const;

  it.each(REFUSALS)('%s: %s', async (code, error, status, problem) => {
    coordinator.startEnrolment.mockResolvedValue({ ok: false, status, code, error });
    const refused = { status, body: expect.objectContaining({ code: problem, detail: error }) };
    expect(await bothDoors(...START)).toEqual([refused, refused]);
  });
});

describe('choosing a mode', () => {
  it('lets a person choose their own tunnel without a login, which managed needs', async () => {
    host.canExpose.mockReturnValue(false);
    expect(await post('/api/remote-access/mode', { mode: 'byo' })).toEqual({
      status: 200,
      body: REPORT,
    });
    expect(coordinator.selectMode).toHaveBeenCalledWith('byo');
    expect(host.stopOwnTunnel).not.toHaveBeenCalled();
  });

  it('turning it off also stops the person’s own tunnel, and not when the coordinator refuses', async () => {
    expect((await post('/api/remote-access/mode', { mode: 'off' })).status).toBe(200);
    expect(host.stopOwnTunnel).toHaveBeenCalledOnce();
    coordinator.selectMode.mockResolvedValue({
      ok: false,
      status: 409,
      code: 'MANAGED_REMOTE_UNAVAILABLE',
      error: 'DorkOS remote access is not available on this computer right now.',
    });
    expect((await post('/api/remote-access/mode', { mode: 'off' })).status).toBe(409);
    expect(host.stopOwnTunnel).toHaveBeenCalledOnce();
  });

  it('refuses a mode it does not know, or none, with its own sentence and the issues', async () => {
    for (const body of [{ mode: 'both' }, undefined]) {
      const [rest, invoke] = await bothDoors(MANAGED[0], MANAGED[1], body);
      for (const res of [rest, invoke]) {
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
          code: 'invalid_request',
          detail: 'Choose off, byo or managed.',
          issues: { fieldErrors: { mode: expect.any(Array) } },
        });
      }
    }
    expect(coordinator.selectMode).not.toHaveBeenCalled();
  });
});
