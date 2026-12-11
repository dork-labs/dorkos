/**
 * The one crossing from the page capabilities (space side) to the copy maker
 * (computer side, `services/publishing-copy/`, step PS2): every call the
 * capabilities make to it goes through {@link PublishCopyPort}, injected into
 * their deps, so tests hand in a fake and the crossing can be rewired once the
 * space-computer contract carries it (spec `publish-and-share` §5.1, §13.6).
 *
 * The default port confines the copy to the agent's folder: the source path is
 * joined to the folder, both are read on their real paths, and a source whose
 * real path is outside the folder answers `not_found`, the same answer as one
 * that does not exist (§5.1). Only then does it ask the copy maker: its folder
 * walk for web files, and its path-list check, on the doc's own folder, for a
 * doc and the pictures it names inside that folder (§5.4). A picture named by
 * an outside address, or one that is not there, is never listed or read.
 *
 * @module services/publishing/copy-port
 */
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  PublishCopyFailure,
  PublishCopyLimits,
  PublishCopyList,
} from '../publishing-copy/index.js';
import { docRenderRefusal } from './doc-render.js';
import type { DocRenderThread } from './doc-render-thread.js';

export type {
  PublishCopyFailure,
  PublishCopyFile,
  PublishCopyLeftOut,
  PublishCopyLimits,
  PublishCopyList,
} from '../publishing-copy/index.js';

/** One copy the capabilities ask for: a path inside one agent's folder. */
export interface PublishCopyRequest {
  /** The agent's folder, absolute: the root the copy may not leave. */
  readonly agentFolder: string;
  /** The source, relative to the agent's folder. */
  readonly path: string;
  /** A folder of web files, or one markdown file. */
  readonly kind: 'web_files' | 'doc';
  /** The copy maker's own limits, from `publishing.limits`. */
  readonly limits: PublishCopyLimits;
}

/** What the capabilities read from the computer side to make a copy. */
export interface PublishCopyPort {
  /**
   * Copy one source inside an agent's folder: its files, the files left out
   * and why, or the reason it cannot be copied.
   *
   * @param request - Which source, in which folder, under which limits.
   */
  copy(request: PublishCopyRequest): Promise<PublishCopyList | PublishCopyFailure>;
}

/** The answer for a source outside the folder or missing: one body for both. */
const NOT_FOUND: PublishCopyFailure = { ok: false, code: 'not_found' };

/**
 * A source's real path, when it stays inside the agent folder's real path and
 * is the right kind of thing (a folder for web files, a `.md` file for a doc).
 *
 * @param request - The copy asked for.
 * @returns The real path, or `undefined` for anything this caller may not copy.
 */
export async function confinedSourcePath(request: PublishCopyRequest): Promise<string | undefined> {
  if (path.isAbsolute(request.path)) return undefined;
  try {
    const root = await realpath(request.agentFolder);
    const source = await realpath(path.join(root, request.path));
    const rel = path.relative(root, source);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
    const info = await stat(source);
    if (request.kind === 'web_files') return info.isDirectory() ? source : undefined;
    return info.isFile() && source.toLowerCase().endsWith('.md') ? source : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The pictures a doc names inside its own folder that are there to copy. One
 * that is not there is left out here, so it shows as its link rather than
 * refusing the whole doc; every other rule is the copy maker's.
 *
 * @param root - The doc's own folder, real path.
 * @param named - The page-relative pictures the doc names.
 */
async function presentPictures(root: string, named: readonly string[]): Promise<string[]> {
  const present: string[] = [];
  for (const rel of named) {
    const there = await lstat(path.join(root, ...rel.split('/'))).catch(() => null);
    if (there !== null) present.push(rel);
  }
  return present;
}

/** The copy maker's folder walk, as `services/publishing-copy/` exports it. */
export type PublishFolderWalk = (opts: {
  root: string;
  dorkHome: string;
  limits: PublishCopyLimits;
  kind: 'web_files' | 'doc';
}) => Promise<PublishCopyList | PublishCopyFailure>;

/** The copy maker's path-list check, as `services/publishing-copy/` exports it. */
export type PublishPathsCheck = (opts: {
  root: string;
  paths: readonly string[];
  dorkHome: string;
  limits: PublishCopyLimits;
  kind?: 'web_files' | 'doc';
}) => Promise<PublishCopyList | PublishCopyFailure>;

/** The copy maker's two calls, handed in at boot. */
export interface PublishCopyMaker {
  /** `walkFolderForPublish`: every file of a folder. */
  readonly walk: PublishFolderWalk;
  /** `checkPathsForPublish`: the files of a given list of paths. */
  readonly checkPaths: PublishPathsCheck;
}

/**
 * The port over this computer's copy maker. Boot hands in its calls, so the
 * space side never imports the computer side's code (the import boundary).
 *
 * @param dorkHome - The data directory, so the copy maker's protected list holds.
 * @param maker - The copy maker's `walkFolderForPublish` and `checkPathsForPublish`.
 * @param docThread - Where a doc is parsed, off the server's thread, to list its pictures.
 */
export function createLocalCopyPort(
  dorkHome: string,
  maker: PublishCopyMaker,
  docThread: DocRenderThread
): PublishCopyPort {
  return {
    async copy(request) {
      const source = await confinedSourcePath(request);
      if (source === undefined) return NOT_FOUND;
      const { limits, kind } = request;
      if (kind === 'web_files') return maker.walk({ root: source, dorkHome, limits, kind });
      // A doc is its one file, from its own folder, then the pictures it names there.
      const root = path.dirname(source);
      const name = path.basename(source);
      const doc = await maker.checkPaths({ root, paths: [name], dorkHome, limits, kind });
      if (!doc.ok) return doc;
      const markdown = doc.files.find((file) => file.path === name);
      if (markdown === undefined) return doc;
      const text = new TextDecoder().decode(markdown.bytes);
      // The cheap first filter; the parse itself runs on its own thread, against the clock.
      const refusal = docRenderRefusal(text);
      if (refusal) return { ok: false, code: 'not_publishable', reason: refusal, path: name };
      const named = await docThread.pictures(text);
      if (!named.ok)
        return { ok: false, code: 'not_publishable', reason: named.reason, path: name };
      const pictures = await presentPictures(root, named.value);
      if (pictures.length === 0) return doc;
      return maker.checkPaths({ root, paths: [name, ...pictures], dorkHome, limits, kind });
    },
  };
}
