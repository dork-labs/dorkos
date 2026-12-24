/**
 * `chat.view_received_message` over HTTP (DOR-3040, Security t1j term 4): on its REST path
 * (`GET /api/chat-messages/{messageId}`) and on `POST /api/capabilities/{id}/invoke` alike, the
 * token in `X-DorkOS-Agent` is resolved by the real identity step, and only a chat's own live
 * turn reads. A person's cookie, a program key, an approval token and a token whose chat is not
 * mid-turn all get the same `403 chat_token_required`; a guessed id and another chat's message
 * get the same `404`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { Logger } from '@dorkos/shared/logger';
import { logger as serverLogger } from '../../lib/logger.js';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { getAuth, initAuth } from '../../services/core/auth/index.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import {
  getAgentIdentityService,
  holdTokenChat,
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { resolveAgentIdentityFromHeaders } from '../../middleware/agent-identity.js';
import { RunStore } from '../../services/runs/run-store.js';
import { chatDomain } from '../../services/conversations/chat-messages/chat-capabilities.js';
import { ChatMessageStore } from '../../services/conversations/chat-messages/chat-message-store.js';
import type { ChatReadDeps } from '../../services/conversations/chat-messages/chat-read.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Keys here are from before the reach, which keep all chats (spec `send-to-an-agent` §8.5,
// DOR-5325): this file pins each door's own answer to a key.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

const CHAT = '3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f';
const OTHER = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const IDLE = '0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b';
const SENDER = '5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9';
const GUESSED = '7c1d2e3f-0000-4000-8000-000000000000';

/** The whole 403 body: nothing beside the fixed code and sentence, so a later field fails a row. */
const TOKEN_REQUIRED = {
  type: 'urn:dorkos:problem:chat_token_required',
  title: 'Only a DorkOS chat’s own turn can read its messages.',
  status: 403,
  code: 'chat_token_required',
  detail: 'Only a DorkOS chat’s own turn can read its messages.',
};

/** The words of the stored message: they must never reach a log line. */
const MESSAGE_TEXT = 'Yes, ship it.';

describe('chat.view_received_message over HTTP: only a chat’s own turn reads', () => {
  let token: string;
  /** Every argument any log line got, from the registry's logger and the server's own. */
  let logged: unknown[][];
  let user: RequestUser | undefined;
  /** A real per-user key, made only by the row that sends one (the gate refuses a made-up key `401`). */
  let programKey = '';

  /** The real chain step, and a signed-in person when a row sets one. */
  const resolving: MiddlewareHandler<ApiEnv> = async (c, next) => {
    if (user) c.set('user', user);
    const identity = await resolveAgentIdentityFromHeaders(
      Object.fromEntries(c.req.raw.headers.entries()),
      'test'
    );
    if (identity) c.set('agentIdentity', identity);
    await next();
  };

  beforeEach(async () => {
    user = undefined;
    logged = [];
    const record = (...args: unknown[]) => {
      logged.push(args);
    };
    for (const level of ['debug', 'info', 'warn', 'error', 'log', 'trace'] as const) {
      vi.spyOn(serverLogger, level).mockImplementation(record);
    }
    for (const level of ['warn', 'log', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation(record);
    }
    const db = createTestDb();
    // Real config and a real auth store: login off and no owner, as on a fresh install.
    const home = mkdtempSync(join(tmpdir(), 'dorkos-received-message-http-'));
    initConfigManager(home);
    initAuth(db, home);
    const store = new ChatMessageStore(db);
    const runs = new RunStore(db, { epoch: '01THISBOOT0000000000000000' });
    runs.create({
      chatKey: CHAT,
      status: 'running',
      openedBy: 'runtime',
      origin: null,
      agentId: 'agent-ana',
    });
    for (const [id, to] of [
      ['m-yes', CHAT],
      ['m-to-other', OTHER],
    ] as const) {
      store.insert({
        id,
        toSessionId: to,
        fromSessionId: SENDER,
        fromAgentPath: '/agents/bo',
        fromAgentId: 'agent-bo',
        fromAgentName: 'Bo',
        fromChatTitle: null,
        kind: 'message',
        text: MESSAGE_TEXT,
        summary: null,
        nonce: `nonce-${id}`,
        delivery: 'queue',
        status: 'delivered',
        queueMessageId: null,
        ceilingJson: JSON.stringify('runtime-default'),
        replyToId: null,
      });
    }
    initCapabilityTierGate({ approvals: new ApprovalService(db) });
    token = await initAgentIdentityService(db).mint({
      agentPath: '/agents/ana',
      displayName: 'Ana',
    });
    holdTokenChat(token, CHAT);
    const registryLogger: Logger = { debug: record, info: record, warn: record, error: record };
    const registry = composeRegistry([chatDomain], {
      logger: registryLogger,
      chatMessageDeps: {
        service: {} as never,
        read: { store, currentId: (id: string) => id } as unknown as ChatReadDeps,
      },
      chatTurnDeps: {
        agentIdForPath: (agentPath) => (agentPath === '/agents/ana' ? 'agent-ana' : undefined),
        resolveChat: (chatId) => chatId,
        liveRun: (chatId) => {
          const run = runs.liveRunOf(chatId);
          return run ? { agentId: run.agentId } : undefined;
        },
        projectorBusy: () => false,
        chatAgentPath: async () => '/agents/ana',
      },
    });
    fixtureTarget.mount(
      honoGroupListener(
        [
          {
            path: '/',
            routes: createCapabilityHttpRoutes({
              registry: () => registry,
              capabilities: chatDomain.capabilities,
            }),
          },
          { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
        ],
        { before: resolving }
      )
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetCapabilityTierGate();
    resetAgentIdentityService();
  });

  /** One read through each door, with what the row sets on it. */
  const doors = {
    rest: (messageId: string, query = '') =>
      request(fixtureServer).get(`/api/chat-messages/${messageId}${query}`),
    invoke: (messageId: string, extra: Record<string, unknown> = {}) =>
      request(fixtureServer)
        .post('/api/capabilities/chat.view_received_message/invoke')
        .send({ messageId, ...extra }),
  };

  /** A request on its way, before the row's headers are set. */
  type Pending = ReturnType<(typeof doors)['rest']>;

  describe.each(['rest', 'invoke'] as const)('through %s', (door) => {
    const read = (messageId: string) => doors[door](messageId);

    it('answers the chat’s own turn with the message and its recorded sender', async () => {
      const res = await read('m-yes').set('X-DorkOS-Agent', token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: 'm-yes',
        kind: 'message',
        from: { kind: 'agent', agentId: 'agent-bo' },
        text: 'Yes, ship it.',
        replyToId: null,
        sentAt: expect.any(String),
        outsideWords: false,
      });
    });

    it.each([
      ['no token', () => {}, (r: Pending) => r],
      [
        'a person’s cookie',
        () => {
          user = { userId: 'person-1', credential: 'cookie', sessionId: 'sess-1' } as RequestUser;
        },
        (r: Pending) => r,
      ],
      [
        'a program key',
        async () => {
          const auth = getAuth()!;
          const signUp = await auth.api.signUpEmail({
            body: {
              email: 'owner' + '@' + 'dork.test',
              password: 'a-long-password-1',
              name: 'Owner',
            },
          });
          const made = await auth.api.createApiKey({
            body: { userId: signUp.user.id, name: 'script' },
          });
          programKey = made.key;
          user = { userId: signUp.user.id, credential: 'api-key', credentialId: made.id };
        },
        (r: Pending) => r.set('Authorization', `Bearer ${programKey}`),
      ],
      [
        'an approval token',
        () => {},
        (r: Pending) => r.set('X-DorkOS-Approval', 'made-up-approval-token'),
      ],
      ['a token that is not real', () => {}, (r: Pending) => r.set('X-DorkOS-Agent', 'nope')],
    ])('refuses %s with 403 chat_token_required', async (_name, arrange, decorate) => {
      await arrange();
      const res = await decorate(read('m-yes'));
      expect(res.status).toBe(403);
      expect(res.body).toEqual(TOKEN_REQUIRED);
    });

    it('refuses a token for a chat that is not mid-turn, while another chat runs', async () => {
      const idle = await getAgentIdentityService()!.mint({
        agentPath: '/agents/ana',
        displayName: 'Ana',
      });
      holdTokenChat(idle, IDLE);
      const res = await read('m-yes').set('X-DorkOS-Agent', idle);
      expect(res.status).toBe(403);
      expect(res.body).toEqual(TOKEN_REQUIRED);
    });

    it('never writes the message text to a log, on a 200, a 403 or a 404', async () => {
      expect((await read('m-yes').set('X-DorkOS-Agent', token)).status).toBe(200);
      expect((await read('m-yes')).status).toBe(403);
      expect((await read('m-to-other').set('X-DorkOS-Agent', token)).status).toBe(404);
      expect((await read(GUESSED).set('X-DorkOS-Agent', token)).status).toBe(404);
      const lines = logged.map((args) =>
        args.map((a) => (typeof a === 'string' ? a : (JSON.stringify(a) ?? String(a)))).join(' ')
      );
      expect(lines.filter((line) => line.includes(MESSAGE_TEXT))).toEqual([]);
    });

    it('answers a guessed id and another chat’s message with identical 404 bodies', async () => {
      const guessed = await read(GUESSED).set('X-DorkOS-Agent', token);
      const other = await read('m-to-other').set('X-DorkOS-Agent', token);
      expect(guessed.status).toBe(404);
      expect(guessed.body).toMatchObject({
        code: 'chat_message_not_found',
        detail: 'No message with that id was sent to this chat.',
      });
      expect(other.status).toBe(404);
      expect(other.body).toEqual(guessed.body);
    });
  });

  // The bar runs before the input is parsed (Security t1j term 3): a caller with no token hears
  // the same 403 whatever it sent, never a 400 that says what the input looks like.
  it.each([
    ['REST, an extra query field', () => doors.rest('m-yes', `?chat=${OTHER}`)],
    ['REST, an over-long id', () => doors.rest('x'.repeat(300))],
    ['REST, a field of the wrong type', () => doors.rest('m-yes', '?chat=a&chat=b')],
    ['/invoke, an extra body field', () => doors.invoke('m-yes', { chat: OTHER })],
    ['/invoke, an over-long id', () => doors.invoke('x'.repeat(300))],
    [
      '/invoke, an id of the wrong type',
      () =>
        request(fixtureServer)
          .post('/api/capabilities/chat.view_received_message/invoke')
          .send({ messageId: 5 }),
    ],
  ])('with no token, refuses %s with the same 403, not a 400', async (_name, send) => {
    const res = await send();
    expect(res.status).toBe(403);
    expect(res.body).toEqual(TOKEN_REQUIRED);
  });

  it.each([
    ['a query field on the REST path', () => doors.rest('m-yes', `?chat=${OTHER}`)],
    ['a body field on /invoke', () => doors.invoke('m-yes', { chat: OTHER })],
    ['a sender on /invoke', () => doors.invoke('m-yes', { from: 'agent-bo' })],
  ])('refuses %s naming a chat or a sender', async (_name, send) => {
    const res = await send().set('X-DorkOS-Agent', token);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request' });
  });
});
