/**
 * The owner's own page, seen inside DorkOS (project canvas-html): the origin
 * lookup, the view token, and the two doors. `POST /api/pages/{pageId}/view-token`
 * answers the install's owner alone; `GET /api/page-views/:token/*` serves only
 * the files of the copy it made, with the workbench serve route's headers.
 *
 * Real records, real auth over a test database, DorkOS Publish's own test
 * service in process; the copy maker is the fixtures' fake deck.
 *
 * @vitest-environment node
 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';

import { env } from '../../../env.js';
import type { ApiEnv } from '../../../http/api-chain.js';
import { createCapabilitiesInvokeRoutes } from '../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../routes/capability-http.js';
import pageOwnerViewRoutes from '../../../routes/page-owner-view.js';
import { isGateExemptPath } from '../../core/auth/gated-paths.js';
import type { RequestUser } from '../../core/auth/session-gate.js';
import { initAuth } from '../../core/auth/index.js';
import { configManager, initConfigManager } from '../../core/config-manager.js';
import { createPageRecordStore, pageDomain } from '../index.js';
import {
  findOwnPageByOrigin,
  forgetOwnPageCopies,
  forgetOwnPageOrigins,
  pageViewTokenSigner,
} from '../page-owner-view.js';

/** How long an origin's answer is kept: one minute, as the module keeps it. */
const OWN_PAGE_ORIGIN_TTL_MS = 60_000;
/** How long a view token works: thirty minutes, as the module mints it. */
const PAGE_VIEW_TOKEN_TTL_MS = 30 * 60_000;
import type { PublishingDeps } from '../publishing-deps.js';
import { testDocThread } from './doc-thread-fixture.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  DECK,
  JUNIPER_FOLDER,
  JUNIPER_ID,
  PUBLISH_ORIGIN,
  deckPort,
  refused,
  usePageHarness,
  type PageHarness,
} from './page-fixtures.js';

const OWNER_ID = 'user-maya';
const OWNER: RequestUser = { userId: OWNER_ID, credential: 'cookie' };
const MEMBER: RequestUser = { userId: 'user-juniper-person', credential: 'cookie' };
/** The owner's own API key: a program's credential, never the owner at the app. */
const OWNER_KEY: RequestUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };

let deck: Record<string, string> = {};
const h = usePageHarness({ copy: deckPort(() => deck) });
let db: ReturnType<typeof createTestDb>;
let user: RequestUser | undefined;

/** The deps the harness's registry holds, rebuilt over the same records and service. */
function depsOf(
  harness: PageHarness,
  fetch: PublishingDeps['fetch'] = (input, init) => harness.service.fetch(new Request(input, init))
): PublishingDeps {
  const agents: Record<string, string> = { [JUNIPER_ID]: JUNIPER_FOLDER };
  return {
    copy: deckPort(() => deck),
    records: createPageRecordStore(harness.home),
    keys: { read: async () => harness.key, set: async () => {}, clear: async () => {} },
    serviceUrl: () => PUBLISH_ORIGIN,
    copyLimits: () => ({ versionBytes: 1_000_000, versionFiles: 100 }),
    docThread: testDocThread(),
    agentFolderOf: (id) => agents[id],
    agentIdOf: (folder) => (folder === JUNIPER_FOLDER ? JUNIPER_ID : undefined),
    agentNameOf: () => undefined,
    pageRoomIdOf: () => undefined,
    channelNamed: () => undefined,
    turnReadOutsideWords: () => false,
    recordMarkRefused: () => undefined,
    markOutside: () => undefined,
    audit: () => undefined,
    fetch,
  };
}

/** Make the owner exist, or not: a row in the auth database. */
function ownerExists(exists: boolean): void {
  db.delete(userTable).run();
  if (!exists) return;
  const now = new Date();
  const row = { id: OWNER_ID, name: 'Maya', email: 'maya@made-up.test', createdAt: now };
  db.insert(userTable)
    .values({ ...row, updatedAt: now })
    .run();
}

const startingRole = env.DORKOS_SERVER_ROLE;
afterEach(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
});

beforeEach(() => {
  deck = { 'index.html': '<h1>Q3 deck</h1>', 'css/style.css': 'h1{color:teal}' };
  forgetOwnPageCopies();
  initConfigManager(h.home);
  db = createTestDb();
  initAuth(db, h.home);
  configManager.set('auth', { enabled: false });
  ownerExists(false);
  user = undefined;
});

/** The page doors, `/invoke` and the view route, with no chain in front: the bar is what answers. */
function app(): Hono<ApiEnv> {
  // As the `/api` chain builds it (`http/api-chain.ts`): a trailing slash names the same route.
  const router = new Hono<ApiEnv>({ strict: false });
  router.use(async (c, next) => {
    if (user) c.set('user', user);
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  router.route(
    '/',
    createCapabilityHttpRoutes({
      registry: () => h.registry,
      capabilities: pageDomain.capabilities,
    })
  );
  router.route('/api/capabilities', createCapabilitiesInvokeRoutes(h.registry));
  router.route('/api/page-views', pageOwnerViewRoutes);
  return router;
}

/** One request, as the app's listener hands it over. */
async function send(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body: object = {}
) {
  const incoming = {
    headers: { host: 'localhost', 'content-type': 'application/json', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    method,
  };
  return app().request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    },
    { incoming }
  );
}

/** Publish Juniper's deck as Maya, and answer its page id and link. */
async function published(): Promise<{ pageId: string; link: string }> {
  const answer = await h.publish(AS_MAYA, { ...DECK, agentId: JUNIPER_ID });
  return { pageId: String(answer.pageId), link: String(answer.link) };
}

describe('findOwnPageByOrigin', () => {
  it('finds the page whose link has the address’s origin, and no other', async () => {
    const { pageId, link } = await published();
    const deps = depsOf(h);
    const origin = new URL(link).origin;
    // The page's id alone: its title is private, and never reaches a canvas document.
    expect(await findOwnPageByOrigin(deps, `${origin}/slides/2`)).toEqual({ pageId });
    expect(await findOwnPageByOrigin(deps, 'https://example.com/')).toBeNull();
    expect(await findOwnPageByOrigin(deps, origin.replace('https:', 'http:'))).toBeNull();
  });

  it('is null when this install has no key', async () => {
    const { link } = await published();
    h.key = undefined;
    expect(await findOwnPageByOrigin(depsOf(h), link)).toBeNull();
  });

  it('names no page when two pages’ links share the origin', async () => {
    const { link } = await published();
    await published();
    const origin = new URL(link).origin;
    // Every listed link moved onto one origin, as DorkOS Publish could answer it.
    const deps = depsOf(h, async (input, init) => {
      const res = await h.service.fetch(new Request(input, init));
      if (!new URL(String(input)).pathname.endsWith('/pages')) return res;
      const list = (await res.json()) as { items: { link: string }[] };
      for (const item of list.items) item.link = `${origin}/${item.link.length}`;
      return Response.json(list, { status: res.status });
    });
    expect(await findOwnPageByOrigin(deps, link)).toBeNull();
  });

  it('keeps an origin’s answer for a minute, until a page is published or taken down', async () => {
    const { pageId, link } = await published();
    let lists = 0;
    const deps = depsOf(h, (input, init) => {
      if (new URL(String(input)).pathname.endsWith('/pages')) lists += 1;
      return h.service.fetch(new Request(input, init));
    });
    const page = { pageId };
    expect(await findOwnPageByOrigin(deps, link, 1_000)).toEqual(page);
    expect(
      await findOwnPageByOrigin(deps, `${link}more`, 1_000 + OWN_PAGE_ORIGIN_TTL_MS - 1)
    ).toEqual(page);
    expect(lists).toBe(1);
    expect(await findOwnPageByOrigin(deps, link, 1_000 + OWN_PAGE_ORIGIN_TTL_MS)).toEqual(page);
    expect(lists).toBe(2);
    forgetOwnPageOrigins();
    await findOwnPageByOrigin(deps, link, 1_000 + OWN_PAGE_ORIGIN_TTL_MS);
    expect(lists).toBe(3);
  });
});

describe('the view token', () => {
  const signer = pageViewTokenSigner;

  it('names its page and copy until it expires', () => {
    const token = signer.mint('pg_q3', 'a'.repeat(64), 1_000);
    expect(signer.verify(token, 1_000 + PAGE_VIEW_TOKEN_TTL_MS - 1)).toEqual({
      ok: true,
      payload: { pageId: 'pg_q3', digest: 'a'.repeat(64), exp: 1_000 + PAGE_VIEW_TOKEN_TTL_MS },
    });
    expect(signer.verify(token, 1_000 + PAGE_VIEW_TOKEN_TTL_MS)).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('refuses a token another key signed, a changed payload and a malformed one', () => {
    const token = signer.mint('pg_q3', 'a'.repeat(64));
    // Another key's signature: same payload, a signature this key never made.
    const [body, sig] = token.split('.');
    const otherSig = `${sig!.startsWith('A') ? 'B' : 'A'}${sig!.slice(1)}`;
    expect(signer.verify(`${body}.${otherSig}`)).toEqual({
      ok: false,
      error: 'bad_signature',
    });
    const forged = Buffer.from(
      JSON.stringify({ pageId: 'pg_other', digest: 'a'.repeat(64), exp: Date.now() + 60_000 })
    ).toString('base64url');
    expect(signer.verify(`${forged}.${sig}`)).toEqual({ ok: false, error: 'bad_signature' });
    expect(signer.verify('no-dot')).toEqual({ ok: false, error: 'malformed' });
  });
});

describe('POST /api/pages/{pageId}/view-token: the install’s owner only', () => {
  it('answers the person at this computer before anyone owns the install', async () => {
    const { pageId } = await published();
    const res = await send('POST', `/api/pages/${pageId}/view-token`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; matchesPublished: boolean };
    expect(body.url).toMatch(/^\/api\/page-views\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/$/);
    expect(body.matchesPublished).toBe(true);
  });

  it('answers the owner’s session, and says when the copy differs from the published one', async () => {
    const { pageId } = await published();
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = OWNER;
    deck = { ...deck, 'index.html': '<h1>Q3 deck, edited</h1>' };
    const res = await send('POST', `/api/pages/${pageId}/view-token`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ matchesPublished: false });
  });

  it('refuses a person signed in to another account', async () => {
    const { pageId } = await published();
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = MEMBER;
    const res = await send('POST', `/api/pages/${pageId}/view-token`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'owner_only' });
  });

  it('refuses an agent', async () => {
    const { pageId } = await published();
    const res = await send('POST', `/api/pages/${pageId}/view-token`, {
      'x-dorkos-agent': 'made-up-agent-token',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'person_only' });
  });

  it('refuses the owner’s own API key, login on or off, on the REST path and on /invoke', async () => {
    const { pageId } = await published();
    ownerExists(true);
    user = OWNER_KEY;
    for (const login of [true, false]) {
      configManager.set('auth', { enabled: login });
      for (const [url, body] of [
        [`/api/pages/${pageId}/view-token`, {}],
        ['/api/capabilities/page.view_token/invoke', { pageId }],
      ] as const) {
        const res = await send('POST', url, { authorization: 'Bearer made-up-key' }, body);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: 'person_only' });
      }
    }
  });

  it('refuses an agent on /invoke', async () => {
    const { pageId } = await published();
    const res = await send(
      'POST',
      '/api/capabilities/page.view_token/invoke',
      { 'x-dorkos-agent': 'made-up-agent-token' },
      { pageId }
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'person_only' });
  });

  it('refuses an agent calling the capability itself', async () => {
    const { pageId } = await published();
    expect(refused(await h.call('page.view_token', { pageId }, AS_JUNIPER))).toMatchObject({
      code: 'PERSON_ONLY',
    });
  });

  it('answers not_found on a hub and on an agent computer, the owner included', async () => {
    const { pageId } = await published();
    configManager.set('auth', { enabled: true });
    ownerExists(true);
    user = OWNER;
    for (const role of ['hub', 'agent-computer'] as const) {
      env.DORKOS_SERVER_ROLE = role;
      const res = await send('POST', `/api/pages/${pageId}/view-token`);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'not_found' });
    }
  });

  it('answers not_found for a page this install has no source for', async () => {
    const res = await send('POST', '/api/pages/pg_nobody/view-token');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'not_found' });
  });
});

describe('GET /api/page-views/:token/*', () => {
  /** A view address for Juniper's deck, minted as the owner. */
  async function viewUrl(): Promise<string> {
    const { pageId } = await published();
    const res = await send('POST', `/api/pages/${pageId}/view-token`);
    return ((await res.json()) as { url: string }).url;
  }

  it('serves the root as index.html, with the workbench serve headers', async () => {
    const url = await viewUrl();
    for (const root of [url, url.slice(0, -1)]) {
      const res = await send('GET', root);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('<h1>Q3 deck</h1>');
      expect(res.headers.get('content-type')).toMatch(/^text\/html/);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp).toContain('sandbox allow-scripts allow-forms allow-popups allow-modals;');
      expect(csp).not.toContain('allow-same-origin');
      expect(csp).toContain("frame-ancestors 'self'");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('content-disposition')).toBe('inline');
    }
  });

  it('serves a file in the copy’s list, and nothing else', async () => {
    const url = await viewUrl();
    const css = await send('GET', `${url}css/style.css`);
    expect(css.status).toBe(200);
    expect(await css.text()).toBe('h1{color:teal}');
    for (const missing of ['nope.html', '.env', 'css']) {
      const res = await send('GET', `${url}${missing}`);
      expect(res.status).toBe(404);
    }
    // A dot segment leaves the view's path altogether, so the copy never answers it.
    expect((await send('GET', `${url}../../package.json`)).status).not.toBe(200);
  });

  it('refuses a token it did not sign, and one for a copy it no longer keeps', async () => {
    const url = await viewUrl();
    const forged = await send('GET', '/api/page-views/bm90LWEtdG9rZW4.c2ln/');
    expect(forged.status).toBe(403);
    expect(forged.headers.get('content-security-policy')).toContain('sandbox');
    forgetOwnPageCopies();
    const gone = await send('GET', url);
    expect(gone.status).toBe(404);
  });

  it('serves a page’s token only its own copy, even when another page has the same files', async () => {
    // Two pages over one deck: one digest, two copies.
    const a = await published();
    const b = await published();
    const tokenFor = async (pageId: string) =>
      ((await (await send('POST', `/api/pages/${pageId}/view-token`)).json()) as { url: string })
        .url;
    const aUrl = await tokenFor(a.pageId);
    forgetOwnPageCopies();
    const bUrl = await tokenFor(b.pageId);
    const digestOf = (url: string) => {
      const verified = pageViewTokenSigner.verify(url.split('/')[3] ?? '');
      return verified.ok ? verified.payload.digest : verified.error;
    };
    expect(digestOf(aUrl)).toBe(digestOf(bUrl));
    expect((await send('GET', bUrl)).status).toBe(200);
    const gone = await send('GET', aUrl);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({
      code: 'not_found',
      detail: 'This copy is gone. Open the page again.',
    });
  });

  it('answers 401 for an expired token', async () => {
    const url = await viewUrl();
    const verified = pageViewTokenSigner.verify(url.split('/')[3] ?? '');
    if (!verified.ok) throw new Error(verified.error);
    const { pageId, digest } = verified.payload;
    const old = pageViewTokenSigner.mint(pageId, digest, Date.now() - PAGE_VIEW_TOKEN_TTL_MS - 1);
    const res = await send('GET', `/api/page-views/${old}/`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'unauthenticated' });
  });

  it('is exempt from the session gate under its own prefix only', () => {
    expect(
      isGateExemptPath('/api/page-views/tok.sig/', '/api/page-views/tok.sig/', 'computer')
    ).toBe(true);
    for (const path of ['/api/page-views', '/api/page-viewsx', '/api/page-viewsx/tok.sig/']) {
      expect(isGateExemptPath(path, path, 'computer')).toBe(false);
    }
  });

  it('serves nothing on a hub or an agent computer, even with a good token', async () => {
    const url = await viewUrl();
    for (const role of ['hub', 'agent-computer'] as const) {
      env.DORKOS_SERVER_ROLE = role;
      expect((await send('GET', url)).status).toBe(404);
    }
  });
});
