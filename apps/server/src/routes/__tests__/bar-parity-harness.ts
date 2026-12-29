/**
 * Shared by the caller-bar parity tests: a made-up capability behind a bar, beside the real hand
 * route whose person check that bar carries, asked by every kind of caller. Real auth over a test
 * database, nothing of ours mocked: an owner is a row in it. No gate runs in front, so the bars
 * answer (the chain's one step after them, the ask for the person's session, does run), and a hand route is asked with input it refuses or for nothing lasting past its bar.
 *
 * @module routes/__tests__/bar-parity-harness
 */
import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PERSON_SESSION_REQUIRED_CODE } from '@dorkos/shared/person-session';
import type { HttpMethod, HttpSurface } from '@dorkos/shared/capabilities';

import { env } from '../../env.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { personSessionRefusal } from '../../http/person-session-refusal.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';

const OWNER_ID = 'user-owner';
const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie', sessionId: 'session-1' };
const NO_SESSION_ID: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-member', credential: 'cookie', sessionId: 'session-2' };
const KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

/** One kind of caller: the posture, who the session gate resolved, and how the request arrived. */
export interface Caller {
  readonly login?: true;
  readonly owner?: true;
  readonly hub?: true;
  readonly agentComputer?: true;
  readonly user?: RequestUser;
  readonly headers?: Record<string, string>;
  readonly peer?: string;
  readonly ingress?: IngressKind;
}

const BEARER = { Authorization: 'Bearer made-up' };
const AGENT = { 'X-DorkOS-Agent': 'x' };
const on = { login: true, owner: true } as const;

/** Every caller kind Security's conformance rows name. */
export const CALLERS: Readonly<Record<string, Caller>> = {
  'the app, first run': {},
  'an agent, first run': { headers: AGENT },
  'an approval token, first run': { headers: { 'X-DorkOS-Approval': 'a' } },
  'a foreign page, first run': { headers: { Origin: 'https://evil.example' } },
  'a null Origin, first run': { headers: { Origin: 'null' } },
  'an unread bearer, first run': { headers: BEARER },
  'the network, first run': { peer: '192.168.1.20', ingress: 'lan' },
  'a caller with no session, login off': { owner: true },
  'a verified key, login off': { owner: true, user: KEY, headers: BEARER },
  'the owner’s cookie, login off': { owner: true, user: OWNER },
  'nobody signed in, login on': { ...on },
  'the owner’s cookie, login on': { ...on, user: OWNER },
  'the owner’s cookie with no session id': { ...on, user: NO_SESSION_ID },
  'a member’s cookie': { ...on, user: MEMBER },
  'a verified key, login on': { ...on, user: KEY, headers: BEARER },
  'an agent, login on': { ...on, headers: AGENT },
  'an agent beside the owner’s cookie': { ...on, user: OWNER, headers: AGENT },
  'an approval token beside the owner’s cookie': {
    ...on,
    user: OWNER,
    headers: { 'X-DorkOS-Approval': 'a' },
  },
  'a foreign page with the owner’s cookie': {
    ...on,
    user: OWNER,
    headers: { Origin: 'https://evil.example' },
  },
  'a null Origin with the owner’s cookie': { ...on, user: OWNER, headers: { Origin: 'null' } },
  'a container port with the owner’s cookie': { ...on, user: OWNER, peer: '172.17.0.1' },
  'the network with the owner’s cookie': {
    ...on,
    user: OWNER,
    peer: '192.168.1.20',
    ingress: 'lan',
  },
  'the relay with the owner’s cookie': { ...on, user: OWNER, ingress: 'relay' },
  'the owner over their own tunnel': { ...on, user: OWNER, ingress: 'own-tunnel' },
  'the owner over managed remote access': { ...on, user: OWNER, ingress: 'managed' },
  'a key over their own tunnel': { ...on, user: KEY, headers: BEARER, ingress: 'own-tunnel' },
  'the app’s window with no session, login off': {
    owner: true,
    headers: { 'X-Client-Id': 'window-1' },
  },
  'the app’s window with no session, login on': { ...on, headers: { 'X-Client-Id': 'window-1' } },
  'an unread X-Api-Key, first run': { headers: { 'X-Api-Key': 'made-up' } },
  'an unread bearer beside the owner’s cookie': { ...on, user: OWNER, headers: BEARER },
  'an agent computer, nobody signed in': { agentComputer: true },
  'an agent computer, an agent': { agentComputer: true, headers: AGENT },
  'an agent computer, a cookie': { ...on, agentComputer: true, user: OWNER },
  'an agent computer, a key': { ...on, agentComputer: true, user: KEY, headers: BEARER },
  'a hub, the owner’s cookie': { ...on, hub: true, user: OWNER },
  'a hub, a member’s cookie': { ...on, hub: true, user: MEMBER },
  'a hub, an agent': { ...on, hub: true, user: OWNER, headers: AGENT },
  'a hub, a key': { ...on, hub: true, user: KEY, headers: BEARER },
  'a hub, nobody signed in': { ...on, hub: true },
};

/** A hand route: its method and path, and its router, built fresh for each request. */
export interface HandRoute {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly url: string;
  /** Where its router is mounted. */
  readonly at: string;
  readonly routes: () => Hono<ApiEnv>;
  /** The capability's own method, where the hand route running its check has another. */
  readonly mounted?: 'GET';
}

/** What one door answered: a bar's refusal, or that the caller got past the bar. */
export type Answer = 'past the bar' | { status: number; code: unknown; detail: unknown };

/** The codes a person check refuses with; any other answer came from past it. */
const BAR_CODES = new Set([
  'person_only',
  'operator_only',
  'owner_only',
  'owner_changed',
  'unauthenticated',
  'forbidden',
  'origin_not_allowed',
  PERSON_SESSION_REQUIRED_CODE,
]);

/**
 * The callers a read's `/invoke` refuses where its `GET` may not: `/invoke` is a `POST`, so once
 * an owner exists the person bars ask it for the session a change needs (`personSessionRequired`).
 */
const A_READ_ON_INVOKE_REFUSES: ReadonlySet<Caller> = new Set([
  CALLERS['a caller with no session, login off']!,
  CALLERS['a verified key, login off']!,
  CALLERS['the app’s window with no session, login off']!,
]);

/**
 * Assert that a capability's two doors gave its hand route's own answer: the REST path always, and
 * `/invoke` always but for {@link A_READ_ON_INVOKE_REFUSES} on a read, which it must refuse.
 *
 * @param who - The caller asked as.
 * @param hand - The hand route.
 * @param answer - What {@link barParityHarness}'s `ask` answered.
 * @returns How many of the two doors the caller got through.
 */
export function expectParity(
  who: Caller,
  hand: HandRoute,
  answer: { hand: Answer; rest: Answer; invoke: Answer }
): number {
  expect(answer.rest).toEqual(answer.hand);
  if (hand.method === 'GET' && A_READ_ON_INVOKE_REFUSES.has(who)) {
    expect(answer.invoke).not.toBe('past the bar');
  } else {
    expect(answer.invoke).toEqual(answer.hand);
  }
  return [answer.rest, answer.invoke].filter((door) => door === 'past the bar').length;
}

/** One made-up capability behind a bar, on its hand route's method. */
export function barredCapability(
  id: `${string}.${string}`,
  method: HandRoute['method'],
  http: Partial<HttpSurface>,
  ran: () => void = () => undefined
) {
  return defineCapability({
    id,
    title: 'Do a made-up thing',
    description: 'A made-up capability behind a caller bar.',
    // A read, so the mount's network line for changes stays out of the way of the bar.
    tier: 'observe',
    area: null,
    areaNote: 'a made-up read',
    input: z.object({}),
    output: z.object({ ran: z.boolean() }),
    surfaces: {
      http: {
        method: method.toLowerCase() as HttpMethod,
        path: `/api/${id}`,
        audience: 'person',
        ...http,
      },
    },
    invoke: async () => {
      ran();
      return { ran: true };
    },
  });
}

/**
 * Set up auth and answer one caller through a capability's two doors and its hand route.
 *
 * @param capabilities - The made-up capabilities, already behind their bars.
 * @param ports - The policies the doors hand a bar that needs one.
 * @param setUp - What else a bar reads, wired to the same database.
 */
export function barParityHarness(
  capabilities: ReturnType<typeof barredCapability>[],
  ports?: CapabilityDoorPorts,
  setUp?: (db: ReturnType<typeof createTestDb>) => void
) {
  const domain = { name: capabilities[0]!.id.split('.')[0]!, capabilities };
  const registry = composeRegistry([domain], { logger: noopLogger });
  let home: string;
  let db: ReturnType<typeof createTestDb>;

  beforeAll(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-bar-parity-')));
    initConfigManager(home);
    db = createTestDb();
    initAuth(db, home);
    setUp?.(db);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  /** One request as the app's listener hands it over, with no chain in front. */
  async function send(
    app: Hono<ApiEnv>,
    method: string,
    url: string,
    who: Caller
  ): Promise<Answer> {
    const router = new Hono<ApiEnv>();
    router.use(async (c, next) => {
      if (who.user) c.set('user', who.user);
      c.set('body', {});
      await next();
    });
    // The chain's own step after a refusal, so a bar that stops noting a missing session shows.
    router.use(personSessionRefusal());
    router.route('/', app);
    const headers = { 'content-type': 'application/json', ...who.headers };
    const incoming = {
      headers: {
        host: 'localhost',
        ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      },
      socket: { remoteAddress: who.peer ?? '127.0.0.1' },
      method,
    };
    if (who.ingress) markIngress(incoming as unknown as IncomingMessage, who.ingress);
    const res = await router.request(
      url,
      { method, headers, ...(method === 'GET' ? {} : { body: '{}' }) },
      { incoming, outgoing: { headersSent: false } }
    );
    const body = (await res.json().catch(() => ({}))) as { code?: unknown; detail?: unknown };
    if (!BAR_CODES.has(String(body.code))) return 'past the bar';
    return { status: res.status, code: body.code, detail: body.detail };
  }

  return {
    registry,
    /**
     * Ask as one caller through the hand route, the capability's REST path and `/invoke`.
     *
     * @param who - The caller.
     * @param id - The capability.
     * @param hand - The hand route its bar came from.
     */
    async ask(who: Caller, id: string, hand: HandRoute) {
      const mutable = env as { DORKOS_SERVER_ROLE?: string };
      const before = mutable.DORKOS_SERVER_ROLE;
      if (who.hub) mutable.DORKOS_SERVER_ROLE = 'hub';
      if (who.agentComputer) mutable.DORKOS_SERVER_ROLE = 'agent-computer';
      configManager.set('auth', { enabled: who.login === true });
      db.delete(userTable).run();
      if (who.owner) {
        const now = new Date();
        db.insert(userTable)
          .values({
            id: OWNER_ID,
            name: 'Owner',
            email: 'owner@made-up.test',
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
      try {
        const byHand = new Hono<ApiEnv>();
        byHand.route(hand.at, hand.routes());
        const mount = createCapabilityHttpRoutes({ registry: () => registry, capabilities, ports });
        const invoke = new Hono<ApiEnv>();
        invoke.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry, ports));
        return {
          hand: await send(byHand, hand.method, `${hand.at}${hand.url}`, who),
          rest: await send(mount, hand.mounted ?? hand.method, `/api/${id}`, who),
          invoke: await send(invoke, 'POST', `/api/capabilities/${id}/invoke`, who),
        };
      } finally {
        mutable.DORKOS_SERVER_ROLE = before;
      }
    },
  };
}
