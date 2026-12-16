/**
 * The shapes the copy maker answers (spec `publish-and-share` §5.2, §5.6): the
 * files it would copy, the files it left out and why, and the refusals.
 *
 * @module services/publishing-copy/types
 */

/** Why a file was left out of a copy (spec `publish-and-share` §5.2), in check order. */
export type PublishCopyLeftOutReason =
  | 'symlink'
  | 'hard_link'
  | 'not_regular_file'
  | 'protected'
  | 'secret_name'
  | 'secret_content'
  | 'hidden_or_tool'
  | 'reserved_name'
  | 'source_map'
  | 'not_web_file'
  | 'bad_name';

/** One file the copy holds, read once from one descriptor and hashed as it was read. */
export interface PublishCopyFile {
  /** The page-relative path, `/`-separated. */
  path: string;
  /** Its size in bytes, as read. */
  size: number;
  /** The sha256 of its bytes, lowercase hex. */
  sha256: string;
  /** The content type it is served as (`publishContentTypeFor`). */
  contentType: string;
  /** Its bytes, exactly as read. */
  bytes: Uint8Array;
}

/** One file the copy left out, named with its reason and the words a person reads. */
export interface PublishCopyLeftOut {
  /** The page-relative path, `/`-separated. A left-out folder is named once, by its own path. */
  path: string;
  /** Which check left it out. */
  reason: PublishCopyLeftOutReason;
  /** The words for the reason, for the list a person is shown. */
  words: string;
}

/** Why no copy could be made. */
export type PublishCopyFailure =
  | { ok: false; code: 'not_found' }
  | { ok: false; code: 'not_publishable'; reason: string; path?: string }
  | { ok: false; code: 'publish_limit'; limit: string; max: number };

/** The list a copy would be made from, before anything is sent (spec §5.6). */
export interface PublishCopyList {
  ok: true;
  /** Every file to be copied, sorted by path. */
  files: PublishCopyFile[];
  /** Every file left out, sorted by path. */
  leftOut: PublishCopyLeftOut[];
  /** For web files: each outside address an HTML file loads from. */
  warnings: string[];
  /** How many files the copy holds. */
  fileCount: number;
  /** How many bytes the copy holds, all files together. */
  totalBytes: number;
  /** The list's digest (`publishListDigest`), which publishing takes as `expectDigest`. */
  digest: string;
}

/** The copy maker's limits for one version: read from `publishing.limits`. */
export interface PublishCopyLimits {
  /** The most bytes one version may hold. */
  versionBytes: number;
  /** The most files one version may hold. */
  versionFiles: number;
}

/** The words a person reads for each reason a file was left out. */
export const LEFT_OUT_WORDS: Readonly<Record<PublishCopyLeftOutReason, string>> = Object.freeze({
  symlink: 'a link to another file',
  hard_link: 'a linked file',
  not_regular_file: 'not an ordinary file',
  protected: 'a protected file',
  secret_name: 'a secret file',
  secret_content: 'holds what looks like a key',
  hidden_or_tool: 'a hidden or tool file',
  reserved_name: 'a name DorkOS keeps',
  source_map: 'a source map',
  not_web_file: 'not a web file',
  bad_name: "a name a link can't reach",
});
