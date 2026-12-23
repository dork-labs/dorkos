/**
 * A small client for DorkOS Publish's contract (`@dork-labs/cloud-api`'s
 * `publish.ts`): the calls the page capabilities make, with the account's key
 * as a bearer token, and the three-step upload (the file list, each missing
 * blob, the commit with the list's digest and the page as last read).
 *
 * Nothing here logs, and no error it raises carries the key, a link or a
 * file's bytes: a refusal keeps only its code, status and the contract's own
 * fields (`reason`, `path`, `limit`, `max`, `missingAbility`).
 *
 * @module services/publishing/publish-client
 */
import { createHash } from 'node:crypto';
import {
  PUBLISH_BLOB_CONTENT_TYPE,
  PUBLISH_SHARING_OFF,
  PublishCommitResponseSchema,
  PublishKeySchema,
  PublishListAddResponseSchema,
  PublishListRemoveResponseSchema,
  PublishNewPasswordResponseSchema,
  PublishOpenLogSchema,
  PublishPageDetailSchema,
  PublishPageListSchema,
  PublishProblemFieldsSchema,
  PublishSetWaysResponseSchema,
  PublishUploadResponseSchema,
  PublishVersionFilesSchema,
  V1_ROUTES,
  publishListDigest,
  v1Path,
  type PublishFile,
  type PublishListEntry,
  type PublishPageExpect,
} from '@dork-labs/cloud-api';
import type { z } from 'zod';

/** A refusal DorkOS Publish answered, by its contract code. */
export class PublishServiceRefusal extends Error {
  /**
   * Keep only the refusal's status, code, contract fields and wait; never its body.
   *
   * @param status - The HTTP status it answered with.
   * @param code - The contract's problem code.
   * @param fields - The contract's extra fields, as read.
   * @param retryAfterMs - How long it asked to wait, when it said, held to {@link MAX_SERVICE_WAIT_MS}.
   */
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields: z.infer<typeof PublishProblemFieldsSchema>,
    readonly retryAfterMs?: number
  ) {
    super(`DorkOS Publish refused the call: ${code}`);
    this.name = 'PublishServiceRefusal';
  }
}

/** DorkOS Publish did not answer, or answered as a passing outage. */
export class PublishServiceUnreachable extends Error {
  constructor() {
    super('DorkOS Publish did not answer.');
    this.name = 'PublishServiceUnreachable';
  }
}

/** One file to publish, with its bytes. */
export interface PublishUploadFile {
  readonly file: PublishFile;
  readonly bytes: Uint8Array;
}

/** What a client is built from. */
export interface PublishClientOptions {
  /** The service's origin, from `DORKOS_PUBLISH_URL`. */
  readonly baseUrl: string;
  /** The account's key. Sent only as the bearer token. */
  readonly key: string;
  /** The fetch to call it with; the global one by default. */
  readonly fetch?: typeof fetch;
}

/** The sha256 of a UTF-8 string, as lowercase hex: the contract's digest hash. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * The longest wait DorkOS Publish may ask a caller to pass on: an hour, as for
 * a Community's `Retry-After` (`communities/remote/pinned-origin.ts`).
 *
 * @internal Exported for testing.
 */
export const MAX_SERVICE_WAIT_MS = 3_600_000;

/**
 * How long the service asked to wait: its body's `retryAfterMs`, else its
 * `Retry-After` header in whole seconds, held to {@link MAX_SERVICE_WAIT_MS}.
 * Anything that is not a positive number is not a wait.
 *
 * @param record - The refusal body.
 * @param header - The `Retry-After` header, when sent.
 */
function serviceWaitMs(record: Record<string, unknown>, header: string | null): number | undefined {
  const asked =
    typeof record.retryAfterMs === 'number'
      ? record.retryAfterMs
      : header !== null && /^\d+$/.test(header.trim())
        ? Number(header.trim()) * 1000
        : undefined;
  if (asked === undefined || !Number.isFinite(asked) || asked <= 0) return undefined;
  return Math.min(asked, MAX_SERVICE_WAIT_MS);
}

/** The contract's own fields on a refusal body, or none. */
function refusalOf(res: Response, body: unknown): PublishServiceRefusal {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof record.code === 'string' ? record.code : 'unknown';
  const fields = PublishProblemFieldsSchema.safeParse(record);
  const wait = serviceWaitMs(record, res.headers.get('retry-after'));
  return new PublishServiceRefusal(res.status, code, fields.success ? fields.data : {}, wait);
}

/**
 * What a `5xx` answer means. Every one is a passing outage, except the
 * contract's `501` `sharing_off` (`PUBLISH_SHARING_OFF`): sharing is switched
 * off in DorkOS Publish, a refusal the app passes on rather than retrying.
 *
 * @param res - The `5xx` answer.
 */
async function serverSideRefusal(res: Response): Promise<Error> {
  if (res.status !== PUBLISH_SHARING_OFF.status) return new PublishServiceUnreachable();
  const data: unknown = await res.json().catch(() => undefined);
  const refusal = refusalOf(res, data);
  return refusal.code === PUBLISH_SHARING_OFF.code ? refusal : new PublishServiceUnreachable();
}

/**
 * Build a client for one key.
 *
 * @param options - The service's origin, the key and the fetch.
 */
export function createPublishClient(options: PublishClientOptions) {
  const doFetch = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/+$/, '');

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { authorization: `Bearer ${options.key}` };
    let payload: BodyInit | undefined;
    if (body instanceof Uint8Array) {
      headers['content-type'] = PUBLISH_BLOB_CONTENT_TYPE;
      payload = new Blob([body as Uint8Array<ArrayBuffer>]);
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res: Response;
    try {
      // A redirect is refused, never followed: the key goes to this origin alone.
      res = await doFetch(`${base}${path}`, { method, headers, body: payload, redirect: 'error' });
    } catch {
      throw new PublishServiceUnreachable();
    }
    if (res.status >= 500) throw await serverSideRefusal(res);
    if (res.status === 204) return undefined;
    const data: unknown = await res.json().catch(() => undefined);
    if (res.status >= 400) throw refusalOf(res, data);
    return data;
  }

  const read = async <S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    body?: unknown
  ) => schema.parse(await call(method, path, body)) as z.infer<S>;

  return {
    /** The key the client holds: whose it is and what it may do. Never its value. */
    key: () => read(PublishKeySchema, 'GET', V1_ROUTES.publishKey),
    /** One page of the account's pages. */
    listPages(page: { cursor?: string; limit?: number }) {
      const query = new URLSearchParams();
      if (page.cursor) query.set('cursor', page.cursor);
      if (page.limit) query.set('limit', String(page.limit));
      const text = query.toString();
      return read(
        PublishPageListSchema,
        'GET',
        `${V1_ROUTES.publishPages}${text ? `?${text}` : ''}`
      );
    },
    /** A page with the versions it keeps. */
    getPage: (pageId: string) => read(PublishPageDetailSchema, 'GET', v1Path.publishPage(pageId)),
    /** Who opened a page, newest first, one page of the log at a time. */
    opens(pageId: string, page: { cursor?: string; limit?: number }) {
      const query = new URLSearchParams();
      if (page.cursor) query.set('cursor', page.cursor);
      if (page.limit) query.set('limit', String(page.limit));
      const text = query.toString();
      return read(
        PublishOpenLogSchema,
        'GET',
        `${v1Path.publishPageOpens(pageId)}${text ? `?${text}` : ''}`
      );
    },
    /** One version's file list. */
    versionFiles: (pageId: string, version: number) =>
      read(PublishVersionFilesSchema, 'GET', v1Path.publishVersionFiles(pageId, version)),
    /**
     * Turn one way in on or off, as last read. Turning the password on answers
     * it once; the caller decides who may see it.
     *
     * @param pageId - The page.
     * @param way - Exactly one way, on or off.
     * @param expect - The page as last read.
     */
    setWays: (
      pageId: string,
      way: { password: boolean } | { link: boolean },
      expect: PublishPageExpect
    ) =>
      read(PublishSetWaysResponseSchema, 'POST', v1Path.publishPageWays(pageId), {
        ...way,
        expect,
      }),
    /** A new password for a page whose password is on, answered once. */
    newPassword: (pageId: string, expect: PublishPageExpect) =>
      read(PublishNewPasswordResponseSchema, 'POST', v1Path.publishPagePassword(pageId), {
        expect,
      }),
    /** Put one entry on a page's list, as last read. A domain answers a notice. */
    addListEntry: (pageId: string, add: PublishListEntry, expect: PublishPageExpect) =>
      read(PublishListAddResponseSchema, 'POST', v1Path.publishPageList(pageId), {
        add,
        expect,
      }),
    /** Take one entry off a page's list, as last read. */
    removeListEntry: (pageId: string, remove: PublishListEntry, expect: PublishPageExpect) =>
      read(PublishListRemoveResponseSchema, 'POST', v1Path.publishPageListRemove(pageId), {
        remove,
        expect,
      }),
    /** Take a page down, as last read. */
    async takeDown(pageId: string, expect: PublishPageExpect): Promise<void> {
      await call('DELETE', v1Path.publishPage(pageId), { expect });
    },
    /**
     * Publish a new page, or a new version of one, in the contract's three
     * steps. Only the blobs the account lacks are sent.
     *
     * @param files - The list, with each file's bytes.
     * @param target - A new page's title, or the page to update as last read.
     */
    async publish(
      files: readonly PublishUploadFile[],
      target: { title: string } | { pageId: string; expect: PublishPageExpect }
    ) {
      const list = files.map((entry) => entry.file);
      const start = await read(PublishUploadResponseSchema, 'POST', V1_ROUTES.publishUploads, {
        ...('pageId' in target ? { pageId: target.pageId } : { title: target.title }),
        files: list,
      });
      for (const hash of start.missing) {
        const blob = files.find((entry) => entry.file.sha256 === hash);
        if (!blob) throw new PublishServiceRefusal(409, 'source_changed', {});
        await call('PUT', v1Path.publishUploadBlob(start.uploadId, hash), blob.bytes);
      }
      return read(PublishCommitResponseSchema, 'POST', v1Path.publishUploadCommit(start.uploadId), {
        expectDigest: publishListDigest(list, sha256Hex),
        ...('pageId' in target ? { expect: target.expect } : {}),
      });
    },
  };
}

/** A client for one key. */
export type PublishClient = ReturnType<typeof createPublishClient>;
