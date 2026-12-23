/**
 * The owner's own published page, seen inside DorkOS (project canvas-html).
 *
 * A page on DorkOS Publish refuses to be framed, the owner's own included, so
 * the canvas shows the owner a fresh local copy instead, never the published
 * bytes and never a credential:
 *
 * - {@link findOwnPageByOrigin} tells a canvas that a refused https address is
 *   one of this install's own pages, by the origin of its link.
 * - {@link ownPageCopy} runs the publish copy maker (`copyPageSource`, with every
 *   check publishing makes) on the page's recorded source, and keeps the files
 *   in memory, by page and digest, a few copies at most.
 * - {@link PageViewTokenSigner} signs `{pageId, digest, exp}` for 30 minutes with
 *   a per-process random key, so the served files' path carries its own right
 *   to be read: a sandboxed frame's requests carry no cookie.
 *
 * The serve route (`routes/page-owner-view.ts`) reads only {@link cachedCopyFile}:
 * it never touches the disk, and serves only files in the copy's own list.
 *
 * @module services/publishing/page-owner-view
 */
import crypto from 'node:crypto';

import { logger } from '../../lib/logger.js';
import { CapabilityToolError } from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { withPublishClient } from './page-access.js';
import { copyPageSource } from './page-copy.js';
import type { PublishingDeps } from './publishing-deps.js';
import { notPublishable, onService, pageNotFound } from './publishing-refusals.js';

/** One of this install's own pages, as a canvas names it: by id alone, never its private title. */
export interface OwnPage {
  /** The page's id on DorkOS Publish. */
  readonly pageId: string;
}

/** The most pages of the owner's list read to find one origin. */
const LIST_PAGES_MAX = 10;
/** How many pages each read of the list asks for. */
const LIST_PAGE_SIZE = 100;

/** A URL's origin, or `undefined` when it does not parse or is not https. */
function httpsOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/** How long one origin's answer is kept, so a canvas reopening it asks DorkOS Publish once. */
export const OWN_PAGE_ORIGIN_TTL_MS = 60_000;

/** The kept answers, by origin: the page (or `null`) and when the answer ends, epoch ms. */
const originAnswers = new Map<string, { page: OwnPage | null; until: number }>();

/**
 * The install's own page whose link has the same origin as `url`, or `null`.
 * Only an origin exactly one page's link has names a page: two pages on one
 * origin name neither, since the address can't say which. Any failure to reach
 * DorkOS Publish (no key, no answer) is `null` too: the canvas then refuses the
 * address as it would any page that refuses framing. A found answer, page or
 * `null`, is kept for {@link OWN_PAGE_ORIGIN_TTL_MS}; a failure is not.
 *
 * @param deps - The page capabilities' deps.
 * @param url - The address a canvas was asked to open.
 * @param now - The clock, epoch ms.
 */
export async function findOwnPageByOrigin(
  deps: PublishingDeps,
  url: string,
  now: number = Date.now()
): Promise<OwnPage | null> {
  const origin = httpsOrigin(url);
  if (origin === undefined) return null;
  const kept = originAnswers.get(origin);
  if (kept && now < kept.until) return kept.page;
  try {
    const page = await withPublishClient(deps, async (client) => {
      let cursor: string | undefined;
      let found: OwnPage | null = null;
      for (let read = 0; read < LIST_PAGES_MAX; read += 1) {
        const list = await onService(() =>
          client.listPages({ ...(cursor ? { cursor } : {}), limit: LIST_PAGE_SIZE })
        );
        for (const item of list.items) {
          if (httpsOrigin(item.link) !== origin) continue;
          if (found) return null;
          found = { pageId: item.id };
        }
        if (!list.nextCursor) return found;
        cursor = list.nextCursor;
      }
      // The list goes on past what is read, so a second page on the origin may be unread.
      return null;
    });
    originAnswers.set(origin, { page, until: now + OWN_PAGE_ORIGIN_TTL_MS });
    return page;
  } catch (error) {
    logger.debug('[publishing] own-page lookup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Forget every kept origin answer: a page was published or taken down. */
export function forgetOwnPageOrigins(): void {
  originAnswers.clear();
}

/** One served file of a copy. */
export interface OwnPageFile {
  /** The file's bytes. */
  readonly bytes: Uint8Array;
  /** Its content type, as the copy maker named it. */
  readonly contentType: string;
}

/** A fresh copy of one of the owner's pages. */
export interface OwnPageCopy {
  /** The page it was copied for. */
  readonly pageId: string;
  /** The copy's digest, as the publisher would be shown it. */
  readonly digest: string;
  /** Its files, by path. Only these are ever served. */
  readonly files: ReadonlyMap<string, OwnPageFile>;
  /** Whether the copy is the version the page shows now. */
  readonly matchesPublished: boolean;
}

/** How many copies are kept at once. */
const COPIES_MAX = 4;
/** The most bytes the kept copies hold together. */
const COPIES_BYTES_MAX = 64 * 1024 * 1024;

/** The kept copies, least recently used first, by `${pageId}:${digest}`. */
const copies = new Map<string, { copy: OwnPageCopy; bytes: number }>();

/** A kept copy's key: two pages with the same files are still two copies. */
const copyKey = (pageId: string, digest: string): string => `${pageId}:${digest}`;

/** Keep one copy, dropping the least recently used until the bounds hold. The newest is always kept. */
function keep(copy: OwnPageCopy): void {
  const bytes = [...copy.files.values()].reduce((sum, file) => sum + file.bytes.byteLength, 0);
  const key = copyKey(copy.pageId, copy.digest);
  copies.delete(key);
  copies.set(key, { copy, bytes });
  let total = [...copies.values()].reduce((sum, kept) => sum + kept.bytes, 0);
  for (const [oldest, kept] of copies) {
    if (copies.size <= 1 || (copies.size <= COPIES_MAX && total <= COPIES_BYTES_MAX)) break;
    copies.delete(oldest);
    total -= kept.bytes;
  }
}

/** The tool codes that mean the page, or its source, can't be copied here. */
const NOT_COPYABLE = new Set([
  'PAGE_NOT_FOUND',
  'PAGE_NOT_PUBLISHABLE',
  'PAGE_PUBLISH_LIMIT',
  'PAGE_SOURCE_AGENT_NEEDED',
]);

/**
 * Make a fresh copy of one of the owner's pages from its recorded source,
 * through the publish copy maker, and keep it for the serve route.
 *
 * @param deps - The page capabilities' deps.
 * @param pageId - The page.
 * @param context - Who asks; the copy maker reads an agent's folder only for a person.
 * @throws CapabilityToolError `not_found` for no such page, no recorded source,
 *   or a source that can no longer be copied.
 */
export async function ownPageCopy(
  deps: PublishingDeps,
  pageId: string,
  context: CapabilityHandlerContext
): Promise<OwnPageCopy> {
  try {
    const detail = await withPublishClient(deps, (client) =>
      onService(() => client.getPage(pageId))
    );
    const record = await deps.records.get(pageId);
    if (!record) throw notPublishable('source_unknown');
    const made = await copyPageSource(deps, record.source, detail.page.title, context);
    const files = new Map<string, OwnPageFile>(
      made.files.map((entry) => [
        entry.file.path,
        { bytes: entry.bytes, contentType: entry.file.contentType },
      ])
    );
    const copy: OwnPageCopy = {
      pageId,
      digest: made.preview.digest,
      files,
      matchesPublished: made.preview.digest === detail.page.shownDigest,
    };
    keep(copy);
    return copy;
  } catch (error) {
    const code =
      error instanceof CapabilityToolError ? (error.payload as { code?: unknown }).code : undefined;
    if (typeof code === 'string' && NOT_COPYABLE.has(code)) throw pageNotFound();
    throw error;
  }
}

/** Why a served copy's file is not there. */
export type CachedFileMiss = 'copy_gone' | 'no_file';

/**
 * One file of a kept copy, by the token's page and digest.
 *
 * @param pageId - The page the token names.
 * @param digest - The copy the token names.
 * @param filePath - The file's path in the copy; `index.html` for the root.
 */
export function cachedCopyFile(
  pageId: string,
  digest: string,
  filePath: string
): OwnPageFile | CachedFileMiss {
  const key = copyKey(pageId, digest);
  const kept = copies.get(key);
  if (!kept) return 'copy_gone';
  // A copy being read is the newest used: it is the last the bounds drop.
  copies.delete(key);
  copies.set(key, kept);
  return kept.copy.files.get(filePath) ?? 'no_file';
}

/**
 * Forget every kept copy and origin answer.
 *
 * @internal Exported for testing.
 */
export function forgetOwnPageCopies(): void {
  copies.clear();
  originAnswers.clear();
}

/** How long a view token lasts. */
export const PAGE_VIEW_TOKEN_TTL_MS = 30 * 60_000;

/** What a view token names. */
export interface PageViewTokenPayload {
  /** The page. */
  readonly pageId: string;
  /** The kept copy. */
  readonly digest: string;
  /** When it ends, epoch ms. */
  readonly exp: number;
}

/** Why a view token was refused. */
export type PageViewTokenError = 'malformed' | 'bad_signature' | 'expired';

/**
 * Mints and checks the view tokens. One per process (the exported signer), so a
 * restart ends every token; a test makes one with a fixed key.
 */
export class PageViewTokenSigner {
  readonly #secret: Buffer;

  /**
   * A signer with its own key.
   *
   * @param secret - A fixed key for tests; a random one by default.
   */
  constructor(secret?: string) {
    this.#secret = secret !== undefined ? Buffer.from(secret) : crypto.randomBytes(32);
  }

  #sign(encoded: string): Buffer {
    return crypto.createHmac('sha256', this.#secret).update(encoded).digest();
  }

  /**
   * A token for one copy of one page, lasting {@link PAGE_VIEW_TOKEN_TTL_MS}.
   *
   * @param pageId - The page.
   * @param digest - The copy.
   * @param now - The clock, epoch ms.
   */
  mint(pageId: string, digest: string, now: number = Date.now()): string {
    const payload: PageViewTokenPayload = { pageId, digest, exp: now + PAGE_VIEW_TOKEN_TTL_MS };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${encoded}.${this.#sign(encoded).toString('base64url')}`;
  }

  /**
   * The token's payload, or why it is refused. The signature is compared in
   * constant time before anything in the payload is read.
   *
   * @param token - The token from the path.
   * @param now - The clock, epoch ms.
   */
  verify(
    token: string,
    now: number = Date.now()
  ): { ok: true; payload: PageViewTokenPayload } | { ok: false; error: PageViewTokenError } {
    const dot = token.indexOf('.');
    if (dot <= 0 || dot === token.length - 1) return { ok: false, error: 'malformed' };
    const encoded = token.slice(0, dot);
    const given = Buffer.from(token.slice(dot + 1), 'base64url');
    const expected = this.#sign(encoded);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      return { ok: false, error: 'bad_signature' };
    }
    let payload: Partial<PageViewTokenPayload>;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      return { ok: false, error: 'malformed' };
    }
    if (
      typeof payload?.pageId !== 'string' ||
      typeof payload.digest !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      return { ok: false, error: 'malformed' };
    }
    if (now >= payload.exp) return { ok: false, error: 'expired' };
    return { ok: true, payload: payload as PageViewTokenPayload };
  }
}

/** The process's signer: its key is random, so no token outlives a restart. */
export const pageViewTokenSigner = new PageViewTokenSigner();

/** Where the served copy's files live: the path the token is part of. */
export const PAGE_VIEW_PATH_PREFIX = '/api/page-views/';
