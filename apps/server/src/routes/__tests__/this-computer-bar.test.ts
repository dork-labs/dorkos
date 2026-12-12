/**
 * The `this-computer` bar (DOR-4978, Security's conformance rows): the person bar with the door's
 * copy, then `classifyRequest(...).kind === 'this-computer'` on the real inbound request. A
 * capability's REST path and `POST /api/capabilities/{id}/invoke` answer every caller with the same
 * status, code and sentence, which are the load gate's and the shell check's hand routes' own,
 * pinned here as literals. Tunnel ingress and forwarding headers are refused on `/invoke` exactly
 * as on the REST path, and below the mount a call with no pass is refused.
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { LoadGateWaitingLine } from '@dorkos/shared/load-gate-queue';

import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { env } from '../../env.js';
import { thisComputerSwitches } from '../../services/core/runtime-doors/this-computer-switches.js';
import {
  loadGateForPerson,
  type LoadGateForPerson,
} from '../../services/core/load-gate/person-actions.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

let home: string;
beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-this-computer-bar-')));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const JOB = '0123456789abcdef';
const gate = {
  waitingJobs: vi.fn(() => []),
  letThrough: vi.fn(() => 'ok' as const),
  markUrgent: vi.fn(() => 'ok' as const),
  moveToFront: vi.fn(() => 'ok' as const),
} as unknown as LoadGateForPerson;
const audit = vi.fn();
const STATUS = { down: true, full: true, canContinue: true, continuing: true };
const continueWithout = vi.fn(() => true);
const capabilities = thisComputerSwitches(() => ({
  ...loadGateForPerson(() => gate),
  shellCheck: () => STATUS,
  continueWithoutShellCheck: continueWithout,
  recordSwitch: audit,
}));
const registry = composeRegistry([{ name: 'system', capabilities }], { logger: noopLogger });
let user: RequestUser | undefined;

/** The mount and `/invoke`, with no chain in front: the bar is what answers. */
function app(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route('/', createCapabilityHttpRoutes({ registry: () => registry, capabilities }));
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return router;
}

/** How a request reaches the server: its headers, its TCP peer and the listener it came through. */
interface Caller {
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly ingress?: 'managed' | 'own-tunnel';
}

/** One request, as the app's listener hands it over. */
async function send(
  method: 'GET' | 'POST',
  url: string,
  body: unknown,
  caller: Caller
): Promise<{ status: number; code: unknown; detail: unknown }> {
  const lower = Object.fromEntries(
    Object.entries(caller.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const incoming = {
    headers: { host: 'localhost', 'content-type': 'application/json', ...lower },
    socket: { remoteAddress: caller.peer ?? '127.0.0.1' },
    method,
  };
  if (caller.ingress) markIngress(incoming as unknown as IncomingMessage, caller.ingress);
  const res = await app().request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json', ...(caller.headers ?? {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    },
    { incoming }
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, code: parsed.code, detail: parsed.detail };
}

/** Each door, as `[method, REST path, body, capability id]`, with the copy's subject and agent line. */
const LOAD_GATE = {
  subject: 'the waiting jobs',
  agent: 'An agent can’t see or change the waiting jobs. Ask a person in the DorkOS app.',
};
const SHELL_CHECK = {
  subject: 'this check',
  agent: 'An agent can’t turn this check off. Ask a person to do it in the DorkOS app.',
};
const DOORS = [
  ['GET', '/api/system/load-gate/waiting', {}, 'system.load_gate_waiting', LOAD_GATE],
  [
    'POST',
    `/api/system/load-gate/jobs/${JOB}/let-through`,
    {},
    'system.let_load_gate_job_through',
    LOAD_GATE,
  ],
  [
    'POST',
    `/api/system/load-gate/jobs/${JOB}/urgent`,
    {},
    'system.mark_load_gate_job_urgent',
    LOAD_GATE,
  ],
  [
    'POST',
    `/api/system/load-gate/jobs/${JOB}/front`,
    {},
    'system.move_load_gate_job_to_front',
    LOAD_GATE,
  ],
  [
    'POST',
    '/api/system/shell-check/continue',
    {},
    'system.continue_without_shell_check',
    SHELL_CHECK,
  ],
] as const;

/** The REST path's answer and `/invoke`'s, for one door. */
async function bothDoors(door: (typeof DOORS)[number], caller: Caller) {
  const [method, url, body, id] = door;
  const input = id.includes('job') && id !== 'system.load_gate_waiting' ? { jobId: JOB } : body;
  return [
    await send(method, url, body, caller),
    await send('POST', `/api/capabilities/${id}/invoke`, input, caller),
  ];
}

const HERE_ONLY = 'Do this at the computer running DorkOS.';

beforeEach(() => {
  vi.clearAllMocks();
  configManager.set('auth', { enabled: false });
  user = undefined;
});

describe('who it refuses, the same on the REST path and on /invoke', () => {
  type Row = readonly [
    string,
    boolean,
    RequestUser | undefined,
    Caller,
    string,
    (copy: typeof LOAD_GATE) => string,
  ];
  const OWNER: RequestUser = { userId: 'owner', credential: 'cookie' };
  const ROWS: readonly Row[] = [
    // From another device the person bar asks for a sign-in even with login off, as the hand routes did.
    [
      'an X-Forwarded-For header, login off, no cookie',
      false,
      undefined,
      { headers: { 'X-Forwarded-For': '203.0.113.9' } },
      'person_only',
      (c) => `Only a person signed in to DorkOS can change ${c.subject}.`,
    ],
    [
      'a page on a foreign origin',
      false,
      undefined,
      { headers: { Origin: 'https://evil.example' } },
      'person_only',
      () => 'Open this from the DorkOS app.',
    ],
    [
      'an agent identity',
      false,
      undefined,
      { headers: { 'X-DorkOS-Agent': 'agent-token' } },
      'person_only',
      (c) => c.agent,
    ],
    [
      'an approval token',
      false,
      undefined,
      { headers: { 'X-DorkOS-Approval': 'approval-token' } },
      'person_only',
      (c) => c.agent,
    ],
    [
      'login on, without the cookie',
      true,
      undefined,
      {},
      'person_only',
      (c) => `Only a person signed in to DorkOS can change ${c.subject}.`,
    ],
    [
      'login on, a key-only caller',
      true,
      { userId: 'owner', credential: 'api-key', credentialId: 'key-1' },
      { headers: { Authorization: 'Bearer made-up-key' } },
      'person_only',
      (c) => `Only a person signed in to DorkOS can change ${c.subject}.`,
    ],
    [
      'managed remote access, signed in',
      true,
      OWNER,
      { ingress: 'managed' },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'the owner over the own tunnel, signed in',
      true,
      { userId: 'owner', credential: 'cookie' },
      { ingress: 'own-tunnel' },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'an X-Forwarded-For header, signed in',
      true,
      OWNER,
      { headers: { 'X-Forwarded-For': '203.0.113.9' } },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'a Forwarded header, signed in',
      true,
      OWNER,
      { headers: { Forwarded: 'for=203.0.113.9' } },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'a peer on the LAN, signed in',
      true,
      OWNER,
      { peer: '192.168.1.20' },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'a container port peer with the owner’s cookie',
      true,
      { userId: 'owner', credential: 'cookie' },
      { peer: '172.17.0.1' },
      'operator_only',
      () => HERE_ONLY,
    ],
    [
      'a Host that names somewhere else, signed in',
      true,
      OWNER,
      { headers: { Host: 'dorkos.example' } },
      'operator_only',
      () => HERE_ONLY,
    ],
  ];

  it.each(ROWS)('%s', async (_name, login, who, caller, code, detail) => {
    configManager.set('auth', { enabled: login });
    user = who;
    for (const door of DOORS) {
      const expected = { status: 403, code, detail: detail(door[4]) };
      expect(await bothDoors(door, caller), door[3]).toEqual([expected, expected]);
    }
    expect(continueWithout).not.toHaveBeenCalled();
    expect(gate.letThrough).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('a hub', async () => {
    const mutable = env as { DORKOS_SERVER_ROLE?: string };
    const before = mutable.DORKOS_SERVER_ROLE;
    mutable.DORKOS_SERVER_ROLE = 'hub';
    user = { userId: 'owner', credential: 'cookie' };
    try {
      for (const door of DOORS) {
        const expected = { status: 403, code: 'operator_only', detail: HERE_ONLY };
        expect(await bothDoors(door, {}), door[3]).toEqual([expected, expected]);
      }
    } finally {
      mutable.DORKOS_SERVER_ROLE = before;
    }
  });

  it('runs before the input is read: a bad job id from another device is refused, not parsed', async () => {
    user = { userId: 'owner', credential: 'cookie' };
    const res = await send(
      'POST',
      '/api/capabilities/system.mark_load_gate_job_urgent/invoke',
      { jobId: 'NOT-A-JOB' },
      { headers: { 'X-Forwarded-For': '203.0.113.9' } }
    );
    expect(res).toEqual({ status: 403, code: 'operator_only', detail: HERE_ONLY });
  });
});

describe('who it lets through, on both doors', () => {
  it.each([
    ['no Origin, login off', false, undefined, {}],
    [
      'the app’s own page, login off',
      false,
      undefined,
      { headers: { Origin: 'http://localhost:4242' } },
    ],
    ['the owner with the cookie, login on', true, { userId: 'owner', credential: 'cookie' }, {}],
  ] as const)('%s', async (_name, login, who, caller) => {
    configManager.set('auth', { enabled: login });
    user = who as RequestUser | undefined;
    for (const door of DOORS) {
      const answers = await bothDoors(door, caller as Caller);
      expect(
        answers.map((answer) => answer.status),
        door[3]
      ).toEqual([200, 200]);
    }
    expect(continueWithout).toHaveBeenCalledTimes(2);
    expect(gate.letThrough).toHaveBeenCalledTimes(2);
  });

  it('answers the hand routes’ own refusals past the bar', async () => {
    const urgent = DOORS[2];
    vi.mocked(gate.markUrgent).mockReturnValueOnce('not-found');
    expect(await send('POST', urgent[1], {}, {})).toEqual({
      status: 404,
      code: 'not_found',
      detail: 'That job isn’t waiting anymore.',
    });
    expect(await send('POST', '/api/system/load-gate/jobs/NOT-A-JOB/urgent', {}, {})).toEqual({
      status: 400,
      code: 'invalid_request',
      detail: 'That isn’t a waiting job’s id.',
    });
    vi.mocked(gate.markUrgent).mockReturnValueOnce('unavailable');
    expect(await send('POST', urgent[1], {}, {})).toMatchObject({
      status: 503,
      detail: 'Couldn’t reach the waiting jobs. Try again.',
    });
    continueWithout.mockReturnValueOnce(false);
    expect(await send('POST', '/api/system/shell-check/continue', {}, {})).toEqual({
      status: 409,
      code: 'conflict',
      detail: 'The check isn’t down, or a restart hasn’t been tried.',
    });
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('below the mount', () => {
  it('refuses a call with no pass, or with a person bar pass, person_only: it never fails open', async () => {
    for (const { id } of capabilities) {
      const input = id === 'system.load_gate_waiting' || id.includes('shell') ? {} : { jobId: JOB };
      await expect(registry.invoke(id, input, {}), id).rejects.toMatchObject({
        payload: { code: 'PERSON_ONLY' },
      });
      await expect(
        registry.invoke(id, input, { personBar: personBarPassed('person') }),
        id
      ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
    expect(continueWithout).not.toHaveBeenCalled();
    expect(gate.waitingJobs).not.toHaveBeenCalled();
  });

  it('refuses a forged pass: a look-alike object or a JSON round-trip of a genuine one', async () => {
    const forgeries = [
      { caller: 'person' },
      JSON.parse(JSON.stringify(thisComputerPassed('person'))) as unknown,
    ];
    for (const { id } of capabilities) {
      const input = id === 'system.load_gate_waiting' || id.includes('shell') ? {} : { jobId: JOB };
      for (const personBar of forgeries) {
        await expect(
          registry.invoke(id, input, { personBar: personBar as never }),
          id
        ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
      }
    }
    expect(continueWithout).not.toHaveBeenCalled();
    expect(gate.waitingJobs).not.toHaveBeenCalled();
  });

  it('shows the doors to agents as closed: person-only, with no MCP tool', () => {
    for (const entry of registry.catalog().capabilities) {
      expect(entry.surfaces.http?.audience, entry.id).toBe('person');
      expect(entry.surfaces.mcp, entry.id).toBeUndefined();
    }
  });

  it('answers the waiting line a person reads', async () => {
    const res = await app().request(
      '/api/system/load-gate/waiting',
      {},
      {
        incoming: { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } },
      }
    );
    expect((await res.json()) as LoadGateWaitingLine).toEqual({ jobs: [] });
  });
});
