/**
 * Shared setup for the Publish tests: made-up keys, and a client for the test
 * service that checks no refusal carries a secret it handed out.
 */
import { expect } from 'vitest';

import * as api from '../../index.js';
import {
  createPublishTestService,
  type PublishTestServiceOptions,
} from './publish-test-service.js';
import { sha256, type TestPublishKey } from './publish-test-store.js';

export { sha256 };

const ALL = ['pages:read', 'pages:publish', 'pages:share', 'pages:narrow'];
const key = (value: string, n: number, label: string, abilities: string[], accountId = 'acct_1') =>
  ({ value, id: `key_${n}`, accountId, label, abilities }) as TestPublishKey;

/** `key-owner` may do anything; `key-agent` read and publish; `key-narrow` read and narrow. */
export const KEYS: TestPublishKey[] = [
  key('key-owner', 1, 'laptop', ALL),
  key('key-agent', 2, 'agent', ['pages:read', 'pages:publish']),
  key('key-narrow', 3, 'tidy', ['pages:read', 'pages:narrow']),
  key('key-other', 4, 'other', ALL, 'acct_2'),
  { ...key('key-ended', 5, 'old', ALL), ended: true },
];

/** One answer, read once. */
export interface Answer {
  status: number;
  data: any;
  text: string;
  headers: Headers;
}

/** A client for a fresh test service. */
export function publishClient(options: Partial<PublishTestServiceOptions> = {}) {
  const service = createPublishTestService({ keys: KEYS, ...options });
  /** Every link, link key and password handed out; no refusal may carry one. */
  const secrets: string[] = [];

  async function call(key: string | null, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = key === null ? {} : { authorization: `Bearer ${key}` };
    const payload =
      body instanceof Uint8Array
        ? new Blob([body as Uint8Array<ArrayBuffer>])
        : body === undefined
          ? undefined
          : JSON.stringify(body);
    const res = await service.fetch(
      new Request(`https://publish.example.invalid${path}`, { method, headers, body: payload })
    );
    const json = res.headers.get('content-type')?.includes('json');
    const text = json ? await res.text() : '';
    const data = json && text ? JSON.parse(text) : undefined;
    if (res.status >= 400) {
      expect(api.ProblemSchema.safeParse(data).success, text).toBe(true);
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    if (data?.page || data?.password || data?.items)
      expect(res.headers.get('cache-control')).toBe('no-store');
    if (data?.page) secrets.push(data.page.link, data.page.linkKey);
    if (typeof data?.password === 'string') secrets.push(data.password);
    return { status: res.status, data, text, headers: res.headers } as Answer;
  }

  /** Publish a new page or a new version, through all three steps. */
  async function publish(
    key: string,
    contents: Record<string, string>,
    target: { title: string } | { page: api.PublishPage }
  ) {
    const built = filesOf(contents);
    const files = built.map((b) => b.file);
    const page = 'page' in target ? target.page : undefined;
    const start = await call(key, 'POST', api.V1_ROUTES.publishUploads, {
      ...(page ? { pageId: page.id } : { title: (target as { title: string }).title }),
      files,
    });
    if (start.status !== 200) return start;
    for (const hash of start.data.missing as string[]) {
      const blob = built.find((b) => b.file.sha256 === hash)!;
      await call(key, 'PUT', api.v1Path.publishUploadBlob(start.data.uploadId, hash), blob.data);
    }
    return call(key, 'POST', api.v1Path.publishUploadCommit(start.data.uploadId), {
      expectDigest: api.publishListDigest(files, sha256),
      ...(page ? { expect: api.publishExpectOf(page) } : {}),
    });
  }

  async function newPage(contents: Record<string, string> = { 'index.html': '<h1>Hi</h1>' }) {
    const res = await publish('key-owner', contents, { title: 'Garden notes' });
    expect(res.status, res.text).toBe(200);
    return api.PublishCommitResponseSchema.parse(res.data).page;
  }

  const setWays = (
    key: string,
    page: api.PublishPage,
    ways: { password?: boolean; link?: boolean }
  ) =>
    call(key, 'POST', api.v1Path.publishPageWays(page.id), {
      ...ways,
      expect: api.publishExpectOf(page),
    });

  /** The page as it is now. */
  const read = async (page: api.PublishPage): Promise<api.PublishPage> =>
    (await call('key-owner', 'GET', api.v1Path.publishPage(page.id))).data.page;

  return { service, call, publish, newPage, setWays, read };
}

/** Files built from text, with their hashes. */
export function filesOf(contents: Record<string, string>) {
  return Object.entries(contents).map(([path, text]) => {
    const data = new TextEncoder().encode(text);
    const contentType = api.publishContentTypeFor(path) ?? 'application/octet-stream';
    return { file: { path, sha256: sha256(data), bytes: data.byteLength, contentType }, data };
  });
}
