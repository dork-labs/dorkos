/**
 * An in-memory DorkOS Publish service: a fetch handler that reads requests,
 * checks keys and abilities, and answers. The rules live in
 * `publish-test-store.ts`. The hosted service runs the same suite.
 */
import type { z } from 'zod';

import * as api from '../../publish.js';
import {
  type Page,
  type TestPublishKey,
  type Upload,
  type Widening,
  PublishStore,
  Refusal,
  TEST_PUBLISH_LIMITS,
  malformed,
  notFound,
  overLimit,
  sha256,
} from './publish-test-store.js';

export type { TestPublishKey } from './publish-test-store.js';

/** How a test service is set up. */
export interface PublishTestServiceOptions {
  keys: readonly TestPublishKey[];
  limits?: Partial<api.PublishLimits>;
  /** Whether a person can sign in to approve a widening. Off: `approval_unavailable`. */
  approval?: boolean;
  /** Whether a page may be opened by link alone. Off: `link_not_available`. */
  linkAvailable?: boolean;
}

const HOUR_MS = 3_600_000;

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

const noContent = () => new Response(null, { status: 204 });

/** Create an in-memory Publish service. */
export function createPublishTestService(options: PublishTestServiceOptions) {
  const store = new PublishStore(
    { ...TEST_PUBLISH_LIMITS, ...options.limits },
    () => new Date(),
    options.linkAvailable !== false
  );
  const { limits } = store;
  const nowMs = () => store.now().getTime();

  function need(key: TestPublishKey, ability: api.PublishAbility) {
    if (!key.abilities.includes(ability)) {
      const title =
        ability === 'pages:share' ? api.PUBLISH_NEEDS_SHARE_MESSAGE : 'This key may not do that.';
      throw new Refusal(403, 'scope_required', title, {
        missingAbility: ability,
      });
    }
  }

  function authenticate(req: Request): TestPublishKey {
    const header = req.headers.get('authorization');
    if (header === null) throw new Refusal(401, 'unauthenticated', 'This request needs a key.');
    const key = options.keys.find((k) => `Bearer ${k.value}` === header && !k.ended);
    if (!key) throw new Refusal(401, 'invalid_token', 'This key does not work.');
    return key;
  }

  async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
    const parsed = schema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) throw malformed();
    return parsed.data;
  }

  /** Answer a change to one page: check expect, apply, record who changed it. */
  function change(
    key: TestPublishKey,
    page: Page,
    expect: api.PublishPageExpect,
    apply: () => object
  ) {
    store.checkExpect(page, expect);
    const extra = apply();
    store.touch(page, key.label);
    return json(200, { page: store.view(page), ...extra });
  }

  async function startUpload(key: TestPublishKey, req: Request) {
    const parsed = await body(req, api.PublishUploadRequestSchema);
    if (parsed.pageId !== undefined) store.ownPage(key.accountId, parsed.pageId);
    else if (parsed.title === undefined) throw malformed();
    const refusal = api.publishRefusal(parsed.files);
    if (refusal)
      throw new Refusal(422, 'not_publishable', 'These files cannot be published.', refusal);
    if (parsed.files.length > limits.versionFiles)
      throw overLimit('version_files', limits.versionFiles);
    if (parsed.files.reduce((s, f) => s + f.bytes, 0) > limits.versionBytes) {
      throw overLimit('version_bytes', limits.versionBytes);
    }
    const open = [...store.uploads.values()].filter(
      (u) => u.accountId === key.accountId && u.expiresAt > nowMs()
    );
    if (open.length >= limits.openUploads) throw overLimit('open_uploads', limits.openUploads);
    const upload: Upload = {
      id: store.id('upl'),
      accountId: key.accountId,
      pageId: parsed.pageId,
      title: parsed.title,
      files: parsed.files,
      expiresAt: nowMs() + HOUR_MS,
    };
    store.uploads.set(upload.id, upload);
    const held = store.blobsOf(key.accountId);
    return json(200, {
      uploadId: upload.id,
      missing: [...new Set(parsed.files.map((f) => f.sha256))].filter((h) => !held.has(h)),
      expiresAt: new Date(upload.expiresAt).toISOString(),
      limits,
    });
  }

  async function putBlob(key: TestPublishKey, upload: Upload, hash: string, req: Request) {
    const listed = upload.files.find((f) => f.sha256 === hash);
    if (!listed) throw malformed('hash_not_in_upload');
    const data = new Uint8Array(await req.arrayBuffer());
    if (data.byteLength !== listed.bytes) throw malformed('size_mismatch');
    if (sha256(data) !== hash) throw malformed('digest_mismatch');
    store.blobsOf(key.accountId).set(hash, data);
    return noContent();
  }

  async function commit(key: TestPublishKey, upload: Upload, req: Request) {
    const parsed = await body(req, api.PublishCommitRequestSchema);
    const digest = api.publishListDigest(upload.files, sha256);
    const held = store.blobsOf(key.accountId);
    if (parsed.expectDigest !== digest) {
      throw new Refusal(409, 'source_changed', 'The files changed from what you expected.');
    }
    if (upload.files.some((f) => !held.has(f.sha256))) throw malformed('blobs_missing');
    let page: Page | undefined;
    if (upload.pageId !== undefined) {
      page = store.ownPage(key.accountId, upload.pageId);
      if (!parsed.expect) throw malformed();
      store.checkExpect(page, parsed.expect);
      if (page.pinned === null) need(key, store.showAbility(page, digest));
    }
    const done = store.commit(upload, digest, key.label, page);
    const { files, ...version } = done.version;
    return json(200, {
      page: store.view(done.page),
      version: { ...version, files: files.length },
      outsideOrigins: store.outsideOrigins(key.accountId, upload.files),
      deletedVersions: done.deletedVersions,
    });
  }

  async function routeUploads(key: TestPublishKey, req: Request, rest: string[]) {
    need(key, 'pages:publish');
    const [uploadId, step, hash, extra] = rest;
    if (uploadId === undefined && req.method === 'POST') return startUpload(key, req);
    const upload = store.uploads.get(uploadId ?? '');
    if (!upload || upload.accountId !== key.accountId || upload.expiresAt <= nowMs()) {
      throw notFound();
    }
    if (step === 'blobs' && hash && !extra && req.method === 'PUT') {
      return putBlob(key, upload, hash, req);
    }
    if (step === 'commit' && !hash && req.method === 'POST') return commit(key, upload, req);
    throw notFound();
  }

  async function routePage(key: TestPublishKey, req: Request, pageId: string, rest: string[]) {
    const [sub, n, leaf] = rest;
    const m = req.method;
    // Refused alike for every page id, before any lookup, when no one can sign in.
    if (sub === 'widening-requests' && !n && m === 'POST') {
      need(key, 'pages:publish');
      if (options.approval !== true) {
        throw new Refusal(409, 'approval_unavailable', 'No one can approve this here yet.');
      }
      const page = store.ownPage(key.accountId, pageId);
      const { call } = await body(req, api.PublishWideningRequestSchema);
      store.checkExpect(page, call.body.expect);
      const w: Widening = {
        id: store.id('wr'),
        accountId: key.accountId,
        pageId,
        call: call as Widening['call'],
        state: 'pending',
        expiresAt: nowMs() + HOUR_MS,
      };
      store.widenings.set(w.id, w);
      return json(202, {
        requestId: w.id,
        approvalUrl: `https://account.example.invalid/approve/${w.id}`,
        expiresAt: new Date(w.expiresAt).toISOString(),
      });
    }
    const reading = m === 'GET';
    const ability: api.PublishAbility = reading
      ? 'pages:read'
      : m === 'DELETE'
        ? 'pages:narrow'
        : sub === 'password' || (sub === 'list' && !n)
          ? 'pages:share'
          : sub === 'list'
            ? 'pages:narrow'
            : 'pages:publish';
    need(key, ability);
    const page = store.ownPage(key.accountId, pageId);

    if (reading && !sub) {
      const versions = [...page.versions]
        .reverse()
        .map(({ files, ...v }) => ({ ...v, files: files.length }));
      return json(200, { page: store.view(page), versions });
    }
    if (reading && sub === 'opens' && !n) {
      // Opens happen on the content side, which a test service does not have.
      return json(200, { items: [], nextCursor: null });
    }
    if (reading && sub === 'versions' && n) {
      const version = store.versionOf(page, Number(n));
      if (leaf === 'files') return json(200, { version: version.version, files: version.files });
      // The suite checks the answer's shape, so this zip is an empty one.
      if (leaf === 'download') {
        return new Response(new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]), {
          headers: {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="page-v${version.version}.zip"`,
            'x-content-type-options': 'nosniff',
            'content-security-policy': 'sandbox',
          },
        });
      }
    }
    if (m === 'DELETE' && !sub) {
      store.checkExpect(page, (await body(req, api.PublishTakeDownRequestSchema)).expect);
      store.pages.delete(page.id);
      return noContent();
    }
    if (m !== 'POST') throw notFound();
    if (sub === 'password' && !n) {
      const { expect } = await body(req, api.PublishNewPasswordRequestSchema);
      return change(key, page, expect, () => {
        if (page.password === null) throw malformed('password_off');
        return { password: store.newPassword(page) };
      });
    }
    if (sub === 'list' && !n) {
      const { add, expect } = await body(req, api.PublishListAddRequestSchema);
      return change(key, page, expect, () => store.addEntry(page, add));
    }
    if (sub === 'list' && n === 'remove') {
      const { remove, expect } = await body(req, api.PublishListRemoveRequestSchema);
      return change(key, page, expect, () => store.removeEntry(page, remove));
    }
    if ((sub === 'pin' || sub === 'unpin') && !n) {
      const { expect, version } =
        sub === 'pin'
          ? await body(req, api.PublishPinRequestSchema)
          : { ...(await body(req, api.PublishUnpinRequestSchema)), version: undefined };
      return change(key, page, expect, () => {
        const target = version === undefined ? null : store.versionOf(page, version).version;
        need(key, store.showAbility(page, store.versionOf(page, target ?? page.newest).digest));
        page.pinned = target;
        return {};
      });
    }
    throw notFound();
  }

  async function route(req: Request): Promise<Response> {
    const parts = new URL(req.url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'v1' || parts[1] !== 'publish') throw notFound();
    const key = authenticate(req);
    const [group, id, ...rest] = parts.slice(2);
    if (group === 'key' && !id && req.method === 'GET') {
      const { id: keyId, accountId, label, abilities } = key;
      return json(200, { keyId, accountId, label, abilities });
    }
    if (group === 'uploads') return routeUploads(key, req, id === undefined ? [] : [id, ...rest]);
    if (group === 'widening-requests' && id && !rest.length && req.method === 'GET') {
      need(key, 'pages:read');
      const w = store.widenings.get(id);
      if (!w || w.accountId !== key.accountId) throw notFound();
      if (w.state === 'pending' && w.expiresAt <= nowMs()) w.state = 'expired';
      const { state, decidedAt } = w;
      return json(200, { requestId: w.id, state, ...(decidedAt ? { decidedAt } : {}) });
    }
    if (group === 'pages' && !id && req.method === 'GET') {
      need(key, 'pages:read');
      const own = [...store.pages.values()].filter((p) => p.accountId === key.accountId);
      return json(200, { items: own.map((p) => store.view(p)), nextCursor: null });
    }
    if (group === 'pages' && id) {
      if (rest[0] === 'ways' && rest.length === 1 && req.method === 'POST') {
        return setWays(key, req, id);
      }
      return routePage(key, req, id, rest);
    }
    throw notFound();
  }

  async function setWays(key: TestPublishKey, req: Request, pageId: string) {
    const parsed = await body(req, api.PublishSetWaysRequestSchema);
    if ([parsed.password, parsed.link].filter((v) => v !== undefined).length !== 1) {
      throw malformed('one_way_per_call');
    }
    need(key, parsed.password === true || parsed.link === true ? 'pages:share' : 'pages:narrow');
    const page = store.ownPage(key.accountId, pageId);
    return change(key, page, parsed.expect, () => store.setWays(page, parsed));
  }

  return {
    async fetch(req: Request): Promise<Response> {
      try {
        return await route(req);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        const { status, code, title, fields } = error;
        return json(status, { code, status, title, ...fields });
      }
    },
    /**
     * A person's answer to a widening request, as the approval page would
     * give it. Test-only: the real answer comes from a signed-in browser.
     * Returns a password an approved request made, which only the approver sees.
     */
    decide(requestId: string, outcome: 'approved' | 'declined') {
      const w = store.widenings.get(requestId);
      if (!w || w.state !== 'pending') throw new Error(`no pending request ${requestId}`);
      return store.decide(w, outcome);
    },
    /** Every blob an account uploaded, by its hash. Test-only: for proving what was sent. */
    heldBlobs(accountId: string): ReadonlyMap<string, Uint8Array> {
      return new Map(store.blobsOf(accountId));
    },
  };
}
