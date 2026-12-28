/**
 * Changing a chat's settings, and marking it opened, on the capability mount
 * (DOR-4978): who each caller is, what is checked first, and
 * that `/invoke` answers as the REST path does.
 *
 * Driven over the real `/api` chain, a real owner sign-in, the real session
 * routes that wire the doors and the real runtime registry, against a runtime
 * double.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents } from '@dorkos/db';

import { initBoundary } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  SessionTouchStore,
  setSessionTouchStore,
} from '../../services/conversations/chat-origin/session-touch-store.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createSessionRoutes } from '../sessions.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

const CHAT = '00000000-0000-4000-8000-0000000000e1';
/** The person's own chat, which no agent may read. */
const HIDDEN = '00000000-0000-4000-8000-0000000000e2';
const BAD_ID = { code: 'invalid_request', detail: 'That chat id isn’t valid.' };
const MODE_IS_YOURS = {
  code: 'person_only',
  detail: 'Only you can change what this chat may do.',
};

const runtime = new FakeAgentRuntime();
let touches: SessionTouchStore;
let folder: string;
/** Every call the registry reports, which is what writes an audit row. */
const reported = vi.fn();

const install = roomAuthorInstall(() => {
  const { capabilities } = chatWindowDomain;
  const registry = composeRegistry([chatWindowDomain], { logger: noopLogger }, reported);
  return [
    { path: '/api/sessions', routes: createSessionRoutes() },
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

beforeAll(async () => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'chat-settings-door-')));
  await initBoundary(folder);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

beforeEach(() => {
  const db = createTestDb();
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('fake');
  touches = new SessionTouchStore(db);
  setSessionTouchStore(touches);
  reported.mockClear();
  runtime.renameSession.mockClear();
  runtime.updateSession.mockReset().mockReturnValue({ updated: true });
  runtime.getSession.mockReset().mockImplementation(async (_cwd, id) => ({
    id,
    title: 'Draft the invoice',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    permissionMode: 'default',
    runtime: 'fake',
  }));
  initSessionVisibility(
    (ids) => new Map(ids.map((id) => [id, id === HIDDEN ? 'participants' : 'space'] as const))
  );
});
afterEach(() => {
  resetSessionVisibility();
  setSessionTouchStore(undefined);
  vi.restoreAllMocks();
});

/** One settings change as a caller, on the REST path. */
const patch = (kind: CallerKind, id: string, settings?: unknown) => {
  const req = install.as(kind, 'patch', `/api/sessions/${id}`).query({ cwd: folder });
  return settings === undefined ? req : req.send(settings as object);
};

/** The same change by id. */
const invoke = (kind: CallerKind, id: string, settings?: unknown) =>
  install
    .as(kind, 'post', '/api/capabilities/sessions.update/invoke')
    .send({ id, cwd: folder, ...(settings === undefined ? {} : { settings }) });

const DOORS = [
  ['the REST path', patch],
  ['/invoke', invoke],
] as const;

describe('sessions.update from your network', () => {
  /** Leave the chat in one mode, as the owner did at this computer. */
  const inMode = (permissionMode: string) =>
    vi.spyOn(runtimeRegistry, 'getSessionSettings').mockResolvedValue({ permissionMode } as never);

  it('refuses a higher mode for a chat from the network on the REST path', async () => {
    inMode('default');
    const res = await patch('network', CHAT, { permissionMode: 'bypassPermissions' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('refuses a higher mode for a chat from the network on /invoke', async () => {
    inMode('default');
    const res = await invoke('network', CHAT, { permissionMode: 'bypassPermissions' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it.each(DOORS)('takes a lower one there, and a higher one here, on %s', async (_door, send) => {
    inMode('bypassPermissions');
    expect((await send('network', CHAT, { permissionMode: 'plan' })).status).toBe(200);
    inMode('default');
    const here = await send('person, login on', CHAT, { permissionMode: 'bypassPermissions' });
    expect(here.status).toBe(200);
    expect(runtime.updateSession).toHaveBeenCalledTimes(2);
  });
});

describe.each(DOORS)('sessions.update on %s', (door, send) => {
  it.each(['verified agent', 'unverified token', 'person, login off'] as const)(
    'keeps a mode change the person’s, whatever else the body holds: %s',
    async (kind) => {
      const res = await send(kind, CHAT, { permissionMode: 'default', title: 5 });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject(MODE_IS_YOURS);
      expect(runtime.updateSession).not.toHaveBeenCalled();
    }
  );

  it('answers a key that sits in no chat as a chat that does not exist', async () => {
    const res = await send('program key', CHAT, { permissionMode: 'default' });
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('asks the person for their session when that is all they are missing', async () => {
    const asked = await send('person, login off', CHAT, { permissionMode: 'plan' }).set(
      'X-DorkOS-App',
      '1'
    );
    expect([asked.status, asked.body.code]).toEqual([401, 'person_session_required']);
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('lets an agent rename a chat it may read, and never one it may not', async () => {
    expect((await send('verified agent', CHAT, { title: 'Send the invoice' })).status).toBe(200);
    expect(runtime.renameSession).toHaveBeenCalledWith(CHAT, 'Send the invoice', folder);
    runtime.updateSession.mockClear();
    // Before its mode and its body are looked at.
    const res = await send('verified agent', HIDDEN, { permissionMode: 'default', title: 5 });
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('checks the mode, then the chat id, then the body', async () => {
    const agent = await send('verified agent', 'nope', { permissionMode: 'plan' });
    expect([agent.status, agent.body.code]).toEqual([403, 'person_only']);
    const id = await send('person, login on', 'nope', { title: 5 });
    expect(id.status).toBe(400);
    expect(id.body).toMatchObject(BAD_ID);
    for (const body of [undefined, [], { title: 5 }]) {
      const res = await send('person, login on', CHAT, body);
      expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
    }
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('says when a stricter mode did not reach the running reply', async () => {
    runtime.updateSession.mockReturnValue({
      updated: true,
      permissionModePendingUntilNextTurn: true,
    });
    const res = await send('person, login on', CHAT, { permissionMode: 'default' });
    // A capability called by id always answers a success with 200.
    expect(res.status).toBe(door === '/invoke' ? 200 : 202);
    expect(res.body).toMatchObject({ id: CHAT, permissionModePendingUntilNextTurn: true });
  });

  it('refuses a model in the gate’s own sentence, however long the id it repeats', async () => {
    runtime.getSupportedModels.mockResolvedValueOnce([
      { value: 'offered', displayName: 'Offered', description: 'The one it runs' },
    ]);
    const model = 'm'.repeat(5000);
    const res = await send('person, login on', CHAT, { model, runtime: 'fake' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: `The fake runtime cannot run model '${model}'. Pick one from the model menu.`,
    });
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('logs a failure once, as any request’s, and never answers with its words', async () => {
    const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined)
    );
    runtime.updateSession.mockImplementation(() => {
      throw new Error('marker-7f3a');
    });
    const res = await send('person, login on', CHAT, { model: undefined, fastMode: true });
    expect([res.status, res.body.code]).toEqual([500, 'internal_error']);
    expect(res.text).not.toContain('marker-7f3a');
    const lines = logged.flatMap((spy) => spy.mock.calls as unknown[][]);
    const marked = lines.filter((line) => JSON.stringify(line).includes('marker-7f3a'));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toEqual([
      '[DorkOS Error]',
      'marker-7f3a',
      expect.objectContaining({ method: 'PATCH', path: `/api/sessions/${CHAT}` }),
    ]);
  });
});

/** Give the owner's key one reach and level; `saved` makes it the command line's own key. */
const keyWith = (reach: 'own' | 'all', level: ProgramLevelName | null, saved = false) => {
  let keyId: string | undefined;
  installProgramReach({
    setting: (id) => {
      keyId = id;
      return { reach, level: level && PROGRAM_LEVELS[level], wordsTrusted: false };
    },
    seated: () => new Set(),
    savedKeyId: () => (saved ? keyId : undefined),
  });
};

describe.each(DOORS)('sessions.update on %s, from a key that reaches every chat', (_door, send) => {
  let approvals: ApprovalService;
  const rename = () => send('program key', CHAT, { title: 'Send the invoice' });

  beforeEach(() => {
    approvals = new ApprovalService(createTestDb());
    initCapabilityTierGate({ approvals });
  });
  afterEach(() => {
    installProgramReach(null);
    resetCapabilityTierGate();
  });

  it.each([null, 'Read only', 'Ask first', 'Act'] as const)(
    'is refused below Full autonomy, and asks nobody (%s)',
    async (level) => {
      keyWith('all', level);
      for (const settings of [{ title: 'Send the invoice' }, { permissionMode: 'plan' }]) {
        const res = await send('program key', CHAT, settings);
        expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
        expect(res.text).toContain('A key needs Full autonomy');
      }
      expect(approvals.listPending()).toEqual([]);
      expect(runtime.renameSession).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['Full autonomy', false],
    ['Read only', true],
  ] as const)('runs unasked: %s, saved key %s', async (level, saved) => {
    keyWith('all', level, saved);
    expect((await rename()).status).toBe(200);
    expect(runtime.renameSession).toHaveBeenCalledWith(CHAT, 'Send the invoice', folder);
    expect(approvals.listPending()).toEqual([]);
  });

  it('refuses a mode from a turned-off agent beside a key, and asks nobody', async () => {
    keyWith('all', 'Full autonomy');
    const mode = { permissionMode: 'plan' };
    const res = await send('program key', CHAT, mode).set('x-test-agent', 'revoked');
    expect(res.status).toBe(403);
    expect(approvals.listPending()).toEqual([]);
    expect(runtime.updateSession).not.toHaveBeenCalled();
  });

  it('answers everyone else about a permission mode, and asks nobody', async () => {
    vi.spyOn(runtimeRegistry, 'getSessionSettings').mockResolvedValue({
      permissionMode: 'default',
    } as never);
    const mode = { permissionMode: 'plan' };
    expect((await send('person, login on', CHAT, mode)).status).toBe(200);
    expect((await send('network', CHAT, mode)).status).toBe(200);
    const agent = await send('verified agent', CHAT, mode);
    expect([agent.status, agent.body.code]).toEqual([403, 'person_only']);
    expect(approvals.listPending()).toEqual([]);
    expect(runtime.updateSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['Full autonomy', false],
    // The command line's saved key, whose level doesn't apply at this computer.
    ['Ask first', true],
  ] as const)(
    'keeps a permission mode the person’s, and asks nobody: %s, saved key %s',
    async (level, saved) => {
      keyWith('all', level, saved);
      const mode = { permissionMode: 'plan' };
      // Alone, beside another field, beside one that is not valid, and for a malformed chat id.
      for (const [id, settings] of [
        [CHAT, mode],
        [CHAT, { ...mode, title: 'Send the invoice' }],
        [CHAT, { ...mode, title: 5 }],
        ['nope', mode],
      ] as const) {
        const res = await send('program key', id, settings);
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject(MODE_IS_YOURS);
      }
      keyWith('own', level, saved);
      const missing = await send('program key', CHAT, mode);
      expect([missing.status, missing.body.code]).toEqual([404, 'session_not_found']);
      expect(approvals.listPending()).toEqual([]);
      expect(runtime.updateSession).not.toHaveBeenCalled();
      expect(runtime.renameSession).not.toHaveBeenCalled();
    }
  );
});

describe('sessions.mark_opened, by id as on its path', () => {
  const opened = (kind: CallerKind, id: string) => [
    install.as(kind, 'post', `/api/sessions/${id}/opened`),
    install.as(kind, 'post', '/api/capabilities/sessions.mark_opened/invoke').send({ id }),
  ];
  /** One open from a window, on the path and then by id. */
  const statuses = async (kind: CallerKind) => {
    const answers: number[] = [];
    for (const req of opened(kind, CHAT)) {
      answers.push((await req.set('X-Client-Id', 'window-1')).status);
    }
    return answers;
  };
  afterEach(() => installProgramReach(null));

  it('saves an open for a person at the app, and reports no action', async () => {
    for (const req of opened('person, login on', CHAT)) await req;
    expect(touches.resolve([CHAT]).size).toBe(0);
    const save = vi.spyOn(touches, 'recordOpened');
    expect(await statuses('person, login on')).toEqual([204, 200]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(touches.resolve([CHAT]).get(CHAT)).toBeDefined();
    expect(reported).not.toHaveBeenCalled();
    // The report is wired: a settings change makes one.
    await patch('person, login on', CHAT, { title: 'Send the invoice' });
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it('saves an open for the owner’s sign-in on the network, both ways', async () => {
    for (const [index, req] of opened('network', CHAT).entries()) {
      touches = new SessionTouchStore(createTestDb());
      setSessionTouchStore(touches);
      const res = await req.set('X-Client-Id', 'phone-1');
      expect(res.status).toBe([204, 200][index]);
      expect(touches.resolve([CHAT]).get(CHAT)?.openedAt).toEqual(expect.any(String));
    }
  });

  it('leaves the one audit row the request always left, naming the route', async () => {
    const db = createTestDb();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    try {
      const [onPath] = opened('person, login on', CHAT);
      await onPath!.set('X-Client-Id', 'window-1');
      await vi.waitFor(() =>
        expect(db.select().from(auditEvents).all()).toMatchObject([
          { action: 'http.post', targetId: '/api/sessions/:id/opened', outcome: 'ok' },
        ])
      );
    } finally {
      resetAuditTrail();
    }
  });

  it('answers an agent the same, and saves nothing', async () => {
    expect(await statuses('verified agent')).toEqual([204, 200]);
    expect(touches.resolve([CHAT]).size).toBe(0);
  });

  it.each([null, 'Read only', 'Ask first', 'Act'] as const)(
    'refuses a key below Full autonomy, and asks nobody: %s',
    async (level) => {
      const approvals = new ApprovalService(createTestDb());
      initCapabilityTierGate({ approvals });
      try {
        keyWith('all', level);
        for (const req of opened('program key', CHAT)) {
          const res = await req.set('X-Client-Id', 'window-1');
          expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
          expect(res.body.detail).toContain('A key needs Full autonomy');
        }
        expect(approvals.listPending()).toEqual([]);
        expect(touches.resolve([CHAT]).size).toBe(0);
      } finally {
        resetCapabilityTierGate();
      }
    }
  );

  it('answers a key at Full autonomy the same, and saves nothing', async () => {
    keyWith('all', 'Full autonomy');
    expect(await statuses('program key')).toEqual([204, 200]);
    expect(touches.resolve([CHAT]).size).toBe(0);
  });

  it('answers an agent about a private chat as a chat that does not exist', async () => {
    for (const req of opened('verified agent', HIDDEN)) {
      const res = await req;
      expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    }
  });

  it('logs a failed open once, as any request’s, and never answers with its words', async () => {
    vi.spyOn(touches, 'recordOpened').mockImplementation(() => {
      throw new Error('marker-51cd');
    });
    const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined)
    );
    for (const req of opened('person, login on', CHAT)) {
      logged.forEach((spy) => spy.mockClear());
      const res = await req.set('X-Client-Id', 'window-1');
      expect([res.status, res.body.code]).toEqual([500, 'internal_error']);
      expect(res.text).not.toContain('marker-51cd');
      const lines = logged.flatMap((spy) => spy.mock.calls as unknown[][]);
      expect(lines.filter((line) => JSON.stringify(line).includes('marker-51cd'))).toEqual([
        [
          '[DorkOS Error]',
          'marker-51cd',
          expect.objectContaining({ method: 'POST', path: `/api/sessions/${CHAT}/opened` }),
        ],
      ]);
    }
  });
});

describe('the command line’s saved key, held to its own chats', () => {
  it('meets another chat as one that does not exist, on every door', async () => {
    keyWith('own', 'Full autonomy', true);
    const byId = '/api/capabilities/sessions.mark_opened/invoke';
    for (const req of [
      patch('program key', CHAT, { title: 'Send the invoice' }),
      invoke('program key', CHAT, { title: 'Send the invoice' }),
      install.as('program key', 'post', `/api/sessions/${CHAT}/opened`),
      install.as('program key', 'post', byId).send({ id: CHAT }),
    ]) {
      const res = await req;
      expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    }
    installProgramReach(null);
    expect(runtime.renameSession).not.toHaveBeenCalled();
    expect(touches.resolve([CHAT]).size).toBe(0);
  });
});

describe('a key held to its own chats', () => {
  it('meets a malformed chat id as a chat that does not exist, on every door', async () => {
    keyWith('own', 'Full autonomy');
    const byId = '/api/capabilities/sessions.mark_opened/invoke';
    const answers: unknown[] = [];
    for (const req of [
      install.as('program key', 'post', '/api/sessions/nope/opened'),
      install.as('program key', 'post', byId).send({ id: 'nope' }),
      patch('program key', 'nope', { title: 'Send the invoice' }),
      invoke('program key', 'nope', { title: 'Send the invoice' }),
      patch('program key', 'nope', { permissionMode: 'plan' }),
      invoke('program key', 'nope', { permissionMode: 'plan' }),
    ]) {
      const res = await req;
      answers.push([res.status, res.body.code]);
    }
    installProgramReach(null);
    expect(answers).toEqual(Array(6).fill([404, 'session_not_found']));
  });
});

describe('an agent whose access was turned off', () => {
  it.each([
    ['patch', `/api/sessions/${CHAT}`, { title: 'Send the invoice' }],
    ['post', '/api/capabilities/sessions.update/invoke', { id: CHAT, settings: { title: 'Mine' } }],
  ] as const)('is refused before anything runs: %s %s', async (method, url, body) => {
    const res = await install.asRevokedAgent(method, url).send(body);
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(runtime.updateSession).not.toHaveBeenCalled();
    expect(runtime.renameSession).not.toHaveBeenCalled();
  });

  it('has nothing saved when it marks a chat opened', async () => {
    for (const [url, status] of [
      [`/api/sessions/${CHAT}/opened`, 204],
      ['/api/capabilities/sessions.mark_opened/invoke', 200],
    ] as const) {
      const res = await install
        .asRevokedAgent('post', url)
        .set('X-Client-Id', 'window-1')
        .send({ id: CHAT });
      expect(res.status).toBe(status);
    }
    expect(touches.resolve([CHAT]).size).toBe(0);
  });
});
