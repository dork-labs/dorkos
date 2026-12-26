/**
 * A folder's chats and a tool server's app on the capability mount (DOR-4978):
 * the hand routes' callers, order, codes and sentences, the same on each
 * capability's own path and on `/invoke`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { logger } from '../../../../lib/logger.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import {
  installPrograms,
  keyUser,
} from '../../../../lib/program-reach/__tests__/program-fixture.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../record/audit/session-visibility.js';
import { composeRegistry } from '../../capabilities/index.js';
import { initConfigManager } from '../../config-manager.js';
import { runtimeRegistry } from '../../runtime-registry.js';
import { chatWindowDomain } from '../chat-window-capabilities.js';
import {
  setAppResourceControl,
  type AppResourceControl,
} from '../chat-doors/chat-app-resource-capability.js';

/** A person's own chat, and one an agent works in. */
const PRIVATE = '00000000-0000-4000-8000-0000000000a1';
const WORK = '00000000-0000-4000-8000-0000000000b2';
const AGENT = { 'X-DorkOS-Agent': 'agent-token' };
const APP = { serverName: 'made-up', uri: 'ui://dashboard/main' };
const PAGE = { mimeType: 'text/html;profile=mcp-app', text: '<html></html>', permissions: [] };

const registry = composeRegistry([chatWindowDomain], { logger: noopLogger });
const runtime = new FakeAgentRuntime('fake-list');
const read = vi.fn<AppResourceControl['read']>();
let keyId: string | undefined;

const server = listeningServer(
  honoGroupListener(
    [
      {
        path: '/',
        routes: createCapabilityHttpRoutes({
          registry: () => registry,
          capabilities: chatWindowDomain.capabilities,
        }),
      },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
      // Building the session routes hands the list its work, as at boot.
      { path: '/api/sessions', routes: createSessionRoutes() },
    ],
    {
      before: async (c, next) => {
        if (keyId) c.set('user', keyUser(keyId));
        await next();
      },
    }
  )
);

/** One call through each door: the capability's own path, then `/invoke`. */
const LIST_DOORS = [
  [
    'its path',
    (query: Record<string, string> = {}) => request(server).get('/api/sessions').query(query),
  ],
  [
    '/invoke',
    (query: Record<string, string> = {}) =>
      request(server).post('/api/capabilities/sessions.list/invoke').send(query),
  ],
] as const;
const APP_DOORS = [
  [
    'its path',
    (id: string, body: Record<string, unknown> = APP) =>
      request(server).post(`/api/sessions/${id}/mcp-app/resource`).send(body),
  ],
  [
    '/invoke',
    (id: string, body: Record<string, unknown> = APP) =>
      request(server)
        .post('/api/capabilities/sessions.read_app_resource/invoke')
        .send({ ...body, id }),
  ],
] as const;

const ids = (res: { body: { sessions: { id: string }[] } }) => res.body.sessions.map((s) => s.id);

let dorkHome: string;
beforeAll(async () => {
  dorkHome = mkdtempSync(join(tmpdir(), 'dork-chat-list-'));
  initConfigManager(dorkHome);
  await initBoundary(dorkHome);
  runtimeRegistry.setDb(createTestDb());
  runtimeRegistry.register(runtime);
});
afterAll(() => {
  setAppResourceControl(undefined);
  rmSync(dorkHome, { recursive: true, force: true });
});
beforeEach(() => {
  keyId = undefined;
  runtime.listSessions.mockReset().mockResolvedValue(
    [PRIVATE, WORK].map((id, i) => ({
      id,
      title: 'Made up',
      createdAt: '2026-10-01',
      updatedAt: `2026-10-0${2 - i}`,
      permissionMode: 'default' as const,
      runtime: 'fake-list',
    }))
  );
  initSessionVisibility(
    (all) => new Map(all.map((id) => [id, id === WORK ? 'space' : 'participants'] as const))
  );
  read.mockReset().mockResolvedValue(PAGE);
  setAppResourceControl({ mayReadChat: (_context, chatId) => chatId !== PRIVATE, read });
});
afterEach(() => {
  resetSessionVisibility();
  installProgramReach(null);
  vi.restoreAllMocks();
});

describe.each(LIST_DOORS)('a folder’s chats, through %s', (_door, list) => {
  it('lists every chat to the person and agent work only to an agent', async () => {
    expect(ids(await list())).toEqual([PRIVATE, WORK]);
    expect(ids(await list().set(AGENT))).toEqual([WORK]);
  });

  it('lists only its seated chats to a key bound to them', async () => {
    installPrograms(
      [{ id: 'key-own', row: { reach: 'own' } }],
      [{ callerKey: 'program:key-own', sessionId: WORK }]
    );
    keyId = 'key-own';
    const res = await list();
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([WORK]);
  });

  it('refuses a cursor another caller got, before any runtime is read', async () => {
    const { nextCursor } = (await list({ limit: '1' })).body;
    runtime.listSessions.mockClear();
    const res = await list({ cursor: nextCursor }).set(AGENT);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request', detail: INVALID_CURSOR_DETAIL });
    expect(runtime.listSessions).not.toHaveBeenCalled();
    expect(ids(await list({ cursor: nextCursor }))).toEqual([WORK]);
  });

  it('refuses a folder outside the boundary before an unknown runtime', async () => {
    const outside = await list({ cwd: '/etc', runtime: 'nope' });
    expect(outside.status).toBe(403);
    expect(outside.body).toMatchObject({
      code: 'outside_boundary',
      detail: 'This chat is outside the allowed directory.',
    });
    const unknown = await list({ runtime: 'nope' });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      code: 'invalid_request',
      detail: 'Unknown runtime: nope',
    });
    const blank = await list({ runtime: '' });
    expect(blank.status).toBe(400);
    expect(blank.body).toMatchObject({ code: 'invalid_request', detail: 'Unknown runtime: ' });
  });
});

describe.each(APP_DOORS)('a tool server’s app, through %s', (_door, open) => {
  it('answers the app', async () => {
    const res = await open(WORK);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(PAGE);
    expect(read).toHaveBeenCalledWith(WORK, APP);
  });

  it('checks the id, then who may read the chat, then the body', async () => {
    const badId = await open('not-a-chat', {});
    expect(badId.status).toBe(400);
    expect(badId.body.detail).toBe('That chat id isn’t valid.');

    const hidden = await open(PRIVATE, {});
    expect(hidden.status).toBe(404);
    expect(hidden.body.code).toBe('session_not_found');

    const badBody = await open(WORK, { uri: 'ui://a' });
    expect(badBody.status).toBe(400);
    expect(badBody.body.issues).toMatchObject({
      fieldErrors: { serverName: [expect.any(String)] },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['APP_SCHEME_REQUIRED', 400, 'invalid_request', 'Resource URI must use the ui:// scheme'],
    ['APP_ADDRESS_INVALID', 400, 'invalid_request', 'That isn’t an app resource address.'],
    ['APP_CHAT_NOT_FOUND', 404, 'session_not_found', 'That chat wasn’t found.'],
    ['APP_NO_SERVERS_YET', 404, 'not_found', 'This chat has no MCP servers yet.'],
    ['APP_SERVER_NOT_FOUND', 404, 'not_found', 'MCP server "made-up" not found for this chat'],
    ['APP_SERVER_NO_SETTINGS', 404, 'not_found', 'No settings for the "made-up" tool server.'],
    ['APP_NOT_FOUND', 404, 'not_found', 'That tool server has no such app.'],
    [
      'APP_NOT_SHOWABLE',
      415,
      'unsupported_media_type',
      'That tool server sent an app DorkOS can’t show.',
    ],
    [
      'APP_READ_FAILED',
      502,
      'upstream_unavailable',
      'The tool server didn’t send its app. Try again.',
    ],
    ['ambiguous', 409, 'conflict', 'This chat ID matches multiple chats.'],
    [
      'history-unavailable',
      503,
      'temporarily_unavailable',
      'Chat history is temporarily unavailable. Try again.',
    ],
  ] as const)('says %s as the hand route did', async (refused, status, code, detail) => {
    read.mockResolvedValue({ refused });
    const res = await open(WORK);
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ code, detail });
  });
});

describe.each(APP_DOORS)(
  'who may open a tool server’s app, by the session routes’ own rule, through %s',
  (_door, open) => {
    /** Refused by the address check, which runs only once the chat may be read. */
    const PAST_THE_RULE = { serverName: 'made-up', uri: 'https://made-up.example' };
    const reaches = async (call: Promise<{ status: number; body: { code: string } }>) => {
      const { status, body } = await call;
      if (status === 404) expect(body.code).toBe('session_not_found');
      else expect(status).toBe(400);
      return status === 400;
    };

    beforeEach(() => {
      // Building the session routes hands the door its real work again.
      createSessionRoutes();
    });

    it('lets the person open any chat’s, and an agent only agent work’s', async () => {
      expect(await reaches(open(PRIVATE, PAST_THE_RULE))).toBe(true);
      expect(await reaches(open(WORK, PAST_THE_RULE).set(AGENT))).toBe(true);
      expect(await reaches(open(PRIVATE, PAST_THE_RULE).set(AGENT))).toBe(false);
    });

    it('lets a key bound to its chats open only theirs', async () => {
      installPrograms(
        [{ id: 'key-own', row: { reach: 'own' } }],
        [{ callerKey: 'program:key-own', sessionId: WORK }]
      );
      keyId = 'key-own';
      expect(await reaches(open(WORK, PAST_THE_RULE))).toBe(true);
      expect(await reaches(open(PRIVATE, PAST_THE_RULE))).toBe(false);
    });

    it('hides a chat still being started, even from the person', async () => {
      initSessionVisibility(
        () => new Map(),
        (all) => new Set(all.filter((id) => id === WORK))
      );
      expect(await reaches(open(WORK, PAST_THE_RULE))).toBe(false);
    });
  }
);

describe('a fault neither door expected', () => {
  it('answers the fixed sentence and logs the error’s class, never its words', async () => {
    const MARKER = 'made-up-secret-path';
    const lines = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level)
    );
    read.mockRejectedValue(new TypeError(MARKER));
    vi.spyOn(runtimeRegistry, 'listRuntimes').mockImplementation(() => {
      throw new TypeError(MARKER);
    });
    for (const call of [
      ...LIST_DOORS.map(
        ([, list]) =>
          () =>
            list()
      ),
      ...APP_DOORS.map(
        ([, open]) =>
          () =>
            open(WORK)
      ),
    ]) {
      const res = await call();
      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({
        code: 'internal_error',
        detail: 'DorkOS hit an error. It’s in the server log.',
      });
    }
    const logged = lines.flatMap((spy) => spy.mock.calls);
    const seen = logged
      .flat()
      .map((part) => (part instanceof Error ? part.stack : JSON.stringify(part)))
      .join('\n');
    expect(seen).not.toContain(MARKER);
    expect(logged.filter(([line]) => line === '[capabilities] chat door failed')).toHaveLength(4);
    expect(seen).toContain('"id":"sessions.list","error":"TypeError"');
  });
});
