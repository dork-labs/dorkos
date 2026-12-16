/**
 * The last step of a copy (spec `publish-and-share` §5.3, §5.6): the kept list
 * is asked the contract's own file rules (`publishRefusal`), its digest is
 * taken (`publishListDigest`), and for web files each outside address an HTML
 * file loads from becomes a warning, since a page loads only from its own
 * origin.
 *
 * @module services/publishing-copy/finish-copy
 */
import { createHash } from 'node:crypto';
import { publishListDigest, publishRefusal } from '@dork-labs/cloud-api';
import type { CopyState } from './copy-state.js';
import { MARKDOWN_CONTENT_TYPE } from './name-rules.js';
import type { PublishCopyFailure, PublishCopyFile, PublishCopyList } from './types.js';

/** The most warnings one list carries. */
const MAX_WARNINGS = 50;

/** A `src` that names an outside address: `http(s)://` or protocol-relative `//`. */
const OUTSIDE_SRC = /\bsrc\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/gi;

/** A `<link>` tag, whose `href` loads a stylesheet, an icon or a font. */
const LINK_TAG = /<link\b[^>]*>/gi;

/** An outside `href` inside one `<link>` tag. */
const OUTSIDE_HREF = /\bhref\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/i;

/** Sort by path in code-unit order, as the digest does. */
function byPath<T extends { path: string }>(a: T, b: T): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** The sha256 of a UTF-8 string, lowercase hex. */
function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Where an address leads, as an origin only: never its path or query, which
 * can carry a token.
 *
 * @param address - An `http(s)://` or `//` address.
 */
function originOf(address: string): string | null {
  try {
    const url = new URL(address.startsWith('//') ? `https:${address}` : address);
    return address.startsWith('//') ? `//${url.host}` : url.origin;
  } catch {
    return null;
  }
}

/**
 * Every outside address one HTML file loads from, as origins.
 *
 * @param html - The file's text.
 */
function outsideOrigins(html: string): string[] {
  const addresses = [...html.matchAll(OUTSIDE_SRC)].map((match) => match[1] ?? '');
  for (const [tag] of html.matchAll(LINK_TAG)) {
    const href = OUTSIDE_HREF.exec(tag)?.[1];
    if (href) addresses.push(href);
  }
  return addresses.map(originOf).filter((origin): origin is string => origin !== null);
}

/**
 * One warning for each outside address an HTML file loads from.
 *
 * @param files - The kept files, sorted.
 */
function loadWarnings(files: readonly PublishCopyFile[]): string[] {
  const warnings = new Set<string>();
  const decoder = new TextDecoder();
  for (const file of files) {
    if (!file.contentType.startsWith('text/html')) continue;
    for (const origin of new Set(outsideOrigins(decoder.decode(file.bytes)))) {
      warnings.add(`${file.path} loads from ${origin}, outside the page.`);
    }
  }
  return [...warnings].slice(0, MAX_WARNINGS);
}

/**
 * Close a copy: the contract's rules on the kept list, its digest, its warnings.
 *
 * @param state - The copy, every file visited.
 * @param opts - Whether `index.html` must be at the top, and whether to warn about outside loads.
 */
export function finishCopy(
  state: CopyState,
  opts: { requireIndex: boolean; warnOutsideLoads: boolean }
): PublishCopyList | PublishCopyFailure {
  const files = [...state.files].sort(byPath);
  const leftOut = [...state.leftOut].sort(byPath);
  // A doc's markdown is a source the page is rendered from, never a file it serves.
  const served = files.filter((file) => file.contentType !== MARKDOWN_CONTENT_TYPE);
  const refusal = publishRefusal(served);
  // `no_index_file` is asked last, after every file passed, so leaving it aside drops nothing.
  if (refusal && (opts.requireIndex || refusal.reason !== 'no_index_file')) {
    return {
      ok: false,
      code: 'not_publishable',
      reason: refusal.reason,
      ...(refusal.path === undefined ? {} : { path: refusal.path }),
    };
  }
  return {
    ok: true,
    files,
    leftOut,
    warnings: opts.warnOutsideLoads ? loadWarnings(files) : [],
    fileCount: files.length,
    totalBytes: state.totalBytes,
    digest: publishListDigest(files, sha256Hex),
  };
}
