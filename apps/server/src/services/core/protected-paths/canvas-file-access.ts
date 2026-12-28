/**
 * How an agent's canvas reaches a local file (DOR-4060): the check every opener
 * asks before a document is recorded, and the one reader behind
 * `read_canvas_document` (a session's own canvas) and `read_canvas` (a room's).
 *
 * An opener (`open_canvas` with a file or markdown `sourcePath`, `open_file`,
 * `open_diff`) is refused before any canvas is touched, so a refused file gets
 * no document, no tab and no line in a room.
 *
 * A read's path is confined to the folder the document's ROW recorded, through the
 * same guard the file route uses, then asked of the protected-files list on its
 * real path (DOR-4060). The file is opened once, never through a symlink, and
 * every later question (is it a file, how many hard links, how big) is asked of
 * THAT descriptor, so it cannot be swapped between the check and the read.
 *
 * Every refusal is handed back as a sentence rather than thrown: none is a
 * failure of the tool, they are all true things about a file.
 *
 * @module services/core/protected-paths/canvas-file-access
 */
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { isRoomCanvasMediaUrl, ownPageIdOf, ownPageViewUrl } from '@dorkos/shared/canvas-media-url';
import type { UiCanvasContent, UiCommand } from '@dorkos/shared/schemas';
import { canvasContentFor } from '@dorkos/shared/canvas-commands';
import { canvasSourcePath } from '@dorkos/shared/canvas-source-key';
import { FILE_LIMITS } from '../../../config/constants.js';
import {
  EMBED_REFUSED_MESSAGE,
  pageRefusesEmbedding,
  type FramingProbe,
} from '../../../lib/embed-check.js';
import { resolveWithinCwd } from '../../../lib/file-route-guards.js';
import { logger } from '../../../lib/logger.js';
import { ownPageAt, type ResolvedOwnPage } from '../../../lib/own-page-resolver.js';
import {
  linkedFileRefusal,
  protectedPathRefusal,
  protectedSourceRefusal,
  type ProtectedFileRefusal,
} from './protected-file-guard.js';

/**
 * A media document's `src` when it names a local file, or `null` for a web
 * address, an inline `data:` value, a file already copied into a room (served
 * by its own membership-checked route) or a document with no `src` at all.
 *
 * @param content - The content about to be written.
 */
function localMediaSource(content: UiCanvasContent): string | null {
  const src = 'src' in content && typeof content.src === 'string' ? content.src : null;
  if (src === null || src.length === 0 || /^(?:https?|data|blob):/i.test(src)) return null;
  if (isRoomCanvasMediaUrl(src)) return null;
  return src.startsWith('file://') ? decodeURIComponent(new URL(src).pathname) : src;
}

/**
 * A browser or url document's address when it names a local file rather than a
 * web page: a bare path, or a `file:` address.
 *
 * @param content - The content about to be written.
 */
function localBrowserSource(content: UiCanvasContent): string | null {
  if (content.type !== 'browser' && content.type !== 'url') return null;
  const url = content.url;
  // The app's own address for one of the owner's pages: served by the app, never a file.
  if (ownPageIdOf(url) !== null) return null;
  if (url.startsWith('file://')) return decodeURIComponent(new URL(url).pathname);
  return url.length === 0 || /^[a-z][a-z0-9+.-]*:/i.test(url) ? null : url;
}

/**
 * Why a canvas command may not name its file, or `null` when it names none or
 * may. Asked before the command reaches any canvas, session or room.
 *
 * @param command - The validated `control_ui` command.
 * @param cwd - Where the turn stands; a relative path resolves against it, as
 *   every canvas writer resolves it.
 */
export function canvasSourceRefusal(
  command: UiCommand,
  cwd: string | undefined
): ProtectedFileRefusal | null {
  const content = canvasContentFor(command);
  return content === null ? null : canvasContentRefusal(content, cwd);
}

/**
 * {@link canvasSourceRefusal} for content already resolved, as a room's writer
 * holds it: the one door every room write passes, the turn tap that applies a
 * Codex or OpenCode turn's command included.
 *
 * @param content - The content about to be written.
 * @param cwd - Where the turn stands.
 */
export function canvasContentRefusal(
  content: UiCanvasContent,
  cwd: string | undefined
): ProtectedFileRefusal | null {
  const source =
    canvasSourcePath(content) ?? localMediaSource(content) ?? localBrowserSource(content);
  if (source === null) return null;
  // With no folder, only an absolute path names a file at all; check it from its own.
  const base = cwd ?? (path.isAbsolute(source) ? path.dirname(source) : undefined);
  return base === undefined ? null : protectedSourceRefusal(source, base);
}

/** Why a canvas will not show a local file: it is outside the agent's folder. */
export interface OutsideFolderRefusal {
  /** Always `OUTSIDE_FOLDER`. */
  code: 'OUTSIDE_FOLDER';
  /** The sentence, naming the path as the agent gave it. */
  message: string;
}

/** The folders a canvas may show a local file from (DOR-3519). */
export interface CanvasFolders {
  /** The chat's folder. A relative path resolves against it, as every canvas writer resolves it. */
  cwd: string | undefined;
  /**
   * For a room's canvas, the destination room's own folders, as the server
   * placed them: the agent's copy of THAT room's files and the room's shared
   * `repo/`. Only an absolute path reaches them. Omitted for a one-on-one chat,
   * whose canvas reads only from `cwd`.
   */
  roomFolders?: readonly string[];
  /**
   * The rooms directory. Inside it only `roomFolders` count, even when `cwd`
   * contains it (a DorkOS dev checkout keeps its data under the repo), so
   * another room's files never pass as the agent's own.
   */
  roomsDir?: string;
}

/**
 * Where `source` really is, when it is inside `folder`: `null` when it is not (or
 * when `folder` itself is outside the boundary), `undefined` when the path could
 * not be judged at all (a NUL byte), which the opener answers in its own words.
 */
async function resolvedWithin(folder: string, source: string): Promise<string | null | undefined> {
  try {
    return (await resolveWithinCwd(folder, source)).resolved;
  } catch (err) {
    return (err as { code?: unknown }).code === 'OUTSIDE_BOUNDARY' ? null : undefined;
  }
}

/** Whether `target` is `root` or inside it. */
function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The real path of a folder, or `null` when it is not on disk. */
async function realFolder(folder: string): Promise<string | null> {
  return fs.realpath(folder).catch(() => null);
}

/**
 * Why a canvas will not show the local file a command names, or `null` when it
 * names none or may (DOR-3519).
 *
 * A file outside the agent's folder (or a link inside it that points out) is an
 * error the agent reads, asked with the file routes' own {@link resolveWithinCwd}.
 * A one-on-one canvas reads a local file only through routes held to the chat's
 * folder, so anything else would be "opened" and then draw an empty card. A room
 * also copies what its canvas shows to every other member, and adds that room's
 * own folders.
 *
 * @param command - The validated `control_ui` command.
 * @param folders - The chat's folder, and for a room its folders and the rooms directory.
 */
async function canvasOutsideFolderRefusal(
  command: UiCommand,
  folders: CanvasFolders
): Promise<OutsideFolderRefusal | null> {
  const content = canvasContentFor(command);
  const { cwd } = folders;
  if (content === null || cwd === undefined) return null;
  const source =
    canvasSourcePath(content) ?? localMediaSource(content) ?? localBrowserSource(content);
  if (source === null) return null;

  let resolved = await resolvedWithin(cwd, source);
  if (resolved === undefined) return null;
  const forRoom = folders.roomFolders !== undefined;
  const roomFolders = (await Promise.all((folders.roomFolders ?? []).map(realFolder))).filter(
    (folder): folder is string => folder !== null
  );
  if (resolved === null && path.isAbsolute(source)) {
    for (const folder of roomFolders) {
      const inRoom = await resolvedWithin(folder, source);
      if (inRoom === undefined) return null;
      if (inRoom !== null) {
        resolved = inRoom;
        break;
      }
    }
  }
  const where = resolved;
  const rooms = folders.roomsDir === undefined ? null : await realFolder(folders.roomsDir);
  const anotherRoomsFile =
    where !== null &&
    rooms !== null &&
    isInside(rooms, where) &&
    !roomFolders.some((folder) => isInside(folder, where));
  if (where !== null && !anotherRoomsFile) return null;
  const limit = forRoom
    ? `your folder or this room's files, and ${source} isn't in either`
    : `your folder, and ${source} is outside it`;
  return {
    code: 'OUTSIDE_FOLDER',
    message: `The canvas only shows files from ${limit}. You can still read the file yourself and show what's in it, or copy it into your folder and open the copy.`,
  };
}

/** Why a canvas will not show a web page: its site refuses to be framed (DOR-5749). */
export interface EmbedRefusal {
  /** Always `EMBED_REFUSED`. */
  code: 'EMBED_REFUSED';
  /** The sentence, with the way that works. */
  message: string;
}

/**
 * A canvas open of one of the install's own pages, which refuses framing, rewritten
 * to show the page by its stable app address instead (`own-page-resolver.ts`).
 */
export interface OwnPageRewrite {
  /** Always `OWN_PAGE`. */
  code: 'OWN_PAGE';
  /** The command to run in place of the one given: an `open_canvas` of a `browser` document. */
  command: UiCommand;
}

/**
 * `command`, opening the owner's own page by its app address. The document
 * takes the title the agent gave, else the link's host (`abc.dork.page`), never
 * the page's own title: the page is private to its owner, and a canvas document
 * is copied wherever the canvas goes, a room's to every member.
 */
function ownPageCommand(
  command: UiCommand,
  page: ResolvedOwnPage,
  link: string,
  givenTitle: string | undefined
): UiCommand {
  // The lookup names a page only for an https address, so the link parses.
  const title = givenTitle?.trim() || new URL(link).host;
  const content = { type: 'browser' as const, url: ownPageViewUrl(page.pageId), title };
  if (command.action === 'open_canvas') return { ...command, content };
  const channel = 'channel' in command ? command.channel : undefined;
  const target = 'target' in command ? command.target : undefined;
  return {
    action: 'open_canvas',
    content,
    ...(channel !== undefined ? { channel } : {}),
    ...(target !== undefined ? { target } : {}),
  };
}

/**
 * Why a canvas will not show what a command names, or `null` when it may: a
 * local file outside the agent's folders ({@link canvasOutsideFolderRefusal}),
 * or a web page whose site refuses to be framed, which would only ever draw a
 * blank frame (`embed-check.ts`). A page that refuses framing but is one of the
 * install's own is no refusal: the answer is the command to run instead
 * ({@link OwnPageRewrite}).
 *
 * @param command - The validated `control_ui` command.
 * @param folders - The chat's folder, and for a room its folders and the rooms directory.
 * @param probe - How a site is asked whether it may be framed; the one in use unless a test hands its own.
 */
export async function canvasPlacementRefusal(
  command: UiCommand,
  folders: CanvasFolders,
  probe?: FramingProbe
): Promise<OutsideFolderRefusal | EmbedRefusal | OwnPageRewrite | null> {
  const outside = await canvasOutsideFolderRefusal(command, folders);
  if (outside !== null) return outside;
  // Asked when a page is opened, never on each update of a document already
  // open: some sites count even a HEAD as using up a single-use link.
  if (command.action === 'update_canvas') return null;
  const content = canvasContentFor(command);
  if (content?.type !== 'browser' && content?.type !== 'url') return null;
  if (!(await pageRefusesEmbedding(content.url, probe))) return null;
  const own = await ownPageAt(content.url);
  if (own !== null) {
    return { code: 'OWN_PAGE', command: ownPageCommand(command, own, content.url, content.title) };
  }
  return { code: 'EMBED_REFUSED', message: EMBED_REFUSED_MESSAGE };
}

/** What a read answers: the text, or `null` and the sentence saying why there is none. */
export interface CanvasFileText {
  /** The file's text, or `null` when there is none to give. */
  content: string | null;
  /** On any refusal, why. */
  reason?: string;
}

/**
 * Read one canvas document's file as text.
 *
 * @param cwd - The directory the ROW recorded, or `null`.
 * @param filePath - The path the document names.
 * @param logContext - What the warning names when a read fails unexpectedly.
 * @returns `content`, and on any refusal the sentence saying why there is none.
 */
export async function readCanvasFileText(
  cwd: string | null,
  filePath: string,
  logContext: Record<string, unknown>
): Promise<CanvasFileText> {
  if (cwd === null) {
    return {
      content: null,
      reason: 'This document does not record which folder its file is in, so it cannot be read.',
    };
  }
  try {
    const { resolved } = await resolveWithinCwd(cwd, filePath);
    const refused = protectedPathRefusal(resolved, cwd);
    if (refused) return { content: null, reason: refused.message };
    const handle = await fs.open(resolved, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return { content: null, reason: 'That path is not a file.' };
      const linked = linkedFileRefusal(stat, resolved);
      if (linked) return { content: null, reason: linked.message };
      if (stat.size > FILE_LIMITS.MAX_TEXT_FILE_BYTES) {
        return { content: null, reason: 'That file is too large to read as text.' };
      }
      const buffer = await handle.readFile();
      // The standard binary heuristic, and git's: a NUL byte anywhere.
      if (buffer.includes(0)) {
        return { content: null, reason: 'That file is not text, so there is nothing to read out.' };
      }
      return { content: buffer.toString('utf8') };
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { content: null, reason: 'That file is not there any more.' };
    logger.warn('[canvas] could not read a canvas document’s file', {
      ...logContext,
      error: err instanceof Error ? err.message : String(err),
    });
    return { content: null, reason: 'That file could not be read just now.' };
  }
}
