/**
 * The one caller check of the `page` domain (`page-caller-check.ts`), looped
 * over `pageDomain.capabilities` on each door: REST, `/invoke` and the external
 * MCP server. A capability added to the domain joins the loop, and has to give
 * its input in {@link INPUTS}.
 *
 * @vitest-environment node
 */
import { Hono, type MiddlewareHandler } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { ApiEnv } from '../../../http/api-chain.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { everyKeyReachesAll } from '../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../lib/program-reach/program-reach.js';
import { createCapabilitiesInvokeRoutes } from '../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../routes/capability-http.js';
import { initAuth } from '../../core/auth/index.js';
import type { RequestUser } from '../../core/auth/session-gate.js';
import { initConfigManager } from '../../core/config-manager.js';
import { registerCapabilitiesAsMcpTools } from '../../core/external-mcp/capability-mcp-tools.js';
import { externalMcpCallerFacts } from '../../core/mcp-server.js';
import { pageDomain } from '../index.js';
import { AS_JUNIPER, DECK, JUNIPER_ID, deckPort, usePageHarness } from './page-fixtures.js';

const OWNER_ID = 'acct-maya';
const OTHER_ID = 'acct-robin';
const CREDENTIALS = ['cookie', 'api-key'] as const;
type Credential = (typeof CREDENTIALS)[number];

/** Every request DorkOS Publish's test service was sent. */
let sent = 0;
const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' })),
  deps: (harness) => ({
    sharingOn: () => true,
    fetch: (input, init) => {
      sent += 1;
      return harness.service.fetch(new Request(input, init));
    },
  }),
});
const target = swappableServer();
let pageId = '';

const SOURCE = { ...DECK, agentId: JUNIPER_ID };
const DIGEST = 'a'.repeat(64);
const SEEN = {
  waysIn: { list: false, password: false, link: false },
  newestVersion: 1,
  pinnedVersion: null,
  shownDigest: DIGEST,
  passwordGeneration: 0,
};

/** An input each capability's schema accepts; the page's id is added where it takes one. */
const INPUTS: Readonly<Record<string, object>> = {
  'page.preview': { pageId: 'PAGE' },
  'page.publish': { source: SOURCE, expectDigest: DIGEST },
  'page.update': { pageId: 'PAGE', expectDigest: DIGEST, expect: SEEN },
  'page.list': {},
  'page.get': { pageId: 'PAGE' },
  'page.opens': { pageId: 'PAGE' },
  'page.take_down': { pageId: 'PAGE' },
  'page.share_password': { pageId: 'PAGE' },
  'page.share_link': { pageId: 'PAGE' },
  'page.new_password': { pageId: 'PAGE' },
  'page.list_add': { pageId: 'PAGE', add: { kind: 'address', value: 'sam@made-up.test' } },
  'page.unshare': { pageId: 'PAGE' },
  'page.view_token': { pageId: 'PAGE' },
};

/** The input of one capability, for the page this test published. */
function inputOf(id: string): Record<string, unknown> {
  const input = INPUTS[id];
  if (!input) throw new Error(`Give ${id} an input in INPUTS, so this file calls it.`);
  return { ...input, ...('pageId' in input ? { pageId } : {}) };
}

beforeEach(async () => {
  const db = createTestDb();
  initConfigManager(h.home);
  initAuth(db, h.home);
  for (const [id, role, at] of [
    [OWNER_ID, 'owner', 1],
    [OTHER_ID, null, 2],
  ] as const) {
    const times = { createdAt: new Date(at), updatedAt: new Date(at) };
    db.insert(userTable)
      .values({ id, name: id, email: `${id}@made-up.test`, role, ...times })
      .run();
  }
  pageId = String((await h.publish(AS_JUNIPER, DECK)).pageId);
  sent = 0;
  // A key its level lets change things, so the page's own check is what answers it.
  everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
});
afterEach(() => installProgramReach(null));

/** The page doors and `/invoke` behind the real chain, as one signed-in account. */
function served(userId: string, credential: Credential) {
  const user: RequestUser =
    credential === 'cookie'
      ? { userId, credential, sessionId: 'session-1' }
      : { userId, credential, credentialId: 'key-1' };
  const before: MiddlewareHandler<ApiEnv> = async (c, next) => {
    c.set('user', user);
    await next();
  };
  const routes = new Hono<ApiEnv>();
  routes.route(
    '/',
    createCapabilityHttpRoutes({
      registry: () => h.registry,
      capabilities: pageDomain.capabilities,
    })
  );
  routes.route('/api/capabilities', createCapabilitiesInvokeRoutes(h.registry));
  return request(target.mount(honoGroupListener({ path: '/', routes }, { before })));
}

/** One call of a capability on one of its HTTP doors. */
async function overHttp(id: string, door: string, userId: string, credential: Credential) {
  const agent = served(userId, credential);
  const input = inputOf(id);
  if (door === '/invoke') return agent.post(`/api/capabilities/${id}/invoke`).send(input);
  const { method, path } = pageDomain.capabilities.find((c) => c.id === id)!.surfaces.http!;
  const call = agent[method as 'get' | 'post' | 'delete'](path.replace('{pageId}', pageId));
  return method === 'post' ? call.send(input) : call;
}

/** One tool call on the external MCP server, built for one account. */
async function overMcp(toolName: string, id: string, caller: { userId: string }) {
  const server = new McpServer({ name: 'pages', version: '1' });
  registerCapabilitiesAsMcpTools(server, h.registry, 'external', externalMcpCallerFacts(caller));
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(near), client.connect(far)]);
  try {
    const result = await client.callTool({ name: toolName, arguments: inputOf(id) });
    return JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
  } finally {
    await client.close();
  }
}

const EMPTY_LIST = { items: [], nextCursor: null };
const IDS = pageDomain.capabilities.map((c) => c.id);
const HTTP_CASES = IDS.flatMap((id) =>
  ['REST', '/invoke'].flatMap((door) => CREDENTIALS.map((credential) => [id, door, credential]))
) as [string, string, Credential][];
const MCP_CASES = pageDomain.capabilities.flatMap((c) =>
  c.surfaces.mcp?.servers.includes('external') ? [[c.id, c.surfaces.mcp.toolName] as const] : []
);

/** Whether the mount's own person bar answers a call before the capability does. */
function mountAnswers(id: string, door: string, credential: Credential): boolean {
  const http = pageDomain.capabilities.find((c) => c.id === id)!.surfaces.http!;
  if (http.callerBar) return true;
  return http.audience === 'person' && door === '/invoke' && credential === 'api-key';
}

describe('every page action uses the shared caller check', () => {
  it.each(IDS)('%s, in its handler', async (id) => {
    const capability = pageDomain.capabilities.find((c) => c.id === id)!;
    // No page deps are here, so a handler or a card's read that went on would throw another error.
    const deps = {} as Parameters<typeof capability.invoke>[0];
    const context = { userId: OTHER_ID, space: { private: true } as const };
    const call = capability.invoke(deps, inputOf(id), context);
    if (id === 'page.list') await expect(call).resolves.toEqual(EMPTY_LIST);
    else await expect(call).rejects.toMatchObject({ payload: { code: 'PAGE_NOT_FOUND' } });
    const named = capability.describeApprovalSubject?.(deps, inputOf(id), context);
    await expect(Promise.resolve(named)).resolves.toBeUndefined();
  });

  it.each(HTTP_CASES)('%s, on %s, %s', async (id, door, credential) => {
    const res = await overHttp(id, door, OTHER_ID, credential);
    if (mountAnswers(id, door, credential)) expect(res.status).toBe(403);
    else if (id === 'page.list') expect(res.body).toMatchObject(EMPTY_LIST);
    else expect(res.body).toMatchObject({ status: 404, code: 'not_found' });
    expect(sent).toBe(0);
  });

  it.each(MCP_CASES)('%s, on the external MCP server', async (id, toolName) => {
    const answer = await overMcp(toolName, id, { userId: OTHER_ID });
    expect(answer).toMatchObject(id === 'page.list' ? EMPTY_LIST : { code: 'PAGE_NOT_FOUND' });
    expect(sent).toBe(0);
  });
});

/**
 * Whether the capability's own rule answers `not_found` after it asked DorkOS
 * Publish for the page: a key copies no folder (`page-callers.test.ts`).
 */
function copiesNothing(id: string, credential: Credential): boolean {
  return id === 'page.preview' && credential === 'api-key';
}

describe('a call the shared caller check lets through reaches the page action', () => {
  it.each(HTTP_CASES)('%s, on %s, %s', async (id, door, credential) => {
    const res = await overHttp(id, door, OWNER_ID, credential);
    if (copiesNothing(id, credential)) expect(sent).toBeGreaterThan(0);
    else expect(res.body.code).not.toBe('not_found');
    if (id === 'page.list') expect(res.body.items).toHaveLength(1);
  });

  it.each(MCP_CASES)('%s, on the external MCP server', async (id, toolName) => {
    const answer = await overMcp(toolName, id, { userId: OWNER_ID });
    if (copiesNothing(id, 'api-key')) expect(sent).toBeGreaterThan(0);
    else expect(answer.code).not.toBe('PAGE_NOT_FOUND');
    if (id === 'page.list') expect(answer.items).toHaveLength(1);
  });

  it.each([
    ['without an account id', AS_JUNIPER],
    ['with an account id', { ...AS_JUNIPER, userId: OWNER_ID }],
  ])('page.get, page.preview and page.take_down, %s', async (_how, context) => {
    expect(await h.call('page.get', { pageId }, context)).toMatchObject({ ok: true });
    expect(await h.call('page.preview', { pageId }, context)).toMatchObject({ ok: true });
    expect(await h.call('page.take_down', { pageId }, context)).toMatchObject({ ok: true });
  });
});
