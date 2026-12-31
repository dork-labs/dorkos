/**
 * Whether reading a canvas document hands the reader outside words (fewer-asks §6).
 *
 * `rooms.read_canvas` follows the room-read rule (`rooms/canvas/read-room-canvas.ts`), built on
 * {@link canvasContentSource} and {@link canvasRecordedWrite} here. `ui.read_canvas_document`, a
 * chat's own canvas, keeps the rule below ({@link canvasReadMark}): it is `answer` in
 * `DORKOS_TOOL_READS`, so the read tags its answer and the registry marks the caller's turn from it.
 *
 * On a chat's own canvas a document reads clean only when all of these hold:
 *
 * - It is a markdown (with no file behind it), json or widget document: its words are the row's.
 *   A url, browser or mcp_app document, and one with a remote `src`, is a page and marks as web.
 *   Every other kind (a file, a diff, a picture or other media) marks.
 * - No mini app opened it.
 * - Every version since it was opened was written by the reader itself, each from a chat that held
 *   no outside words when it wrote ({@link canvasOwnCleanWords}). Any revision by anyone else, or
 *   one no write recorded, marks for good, whatever was written after it.
 *
 * Each write records its writer and, when its chat held outside words, where they came from, so a
 * room's read can pass them on. The record lives in this process: after a restart nothing is
 * recorded. Whether a writing chat held outside words, and its sources, are handed in by the boot
 * (`setCanvasWriterHolds`, `setCanvasWriterSources`); with none handed in, every write holds and
 * names no source. Unknown is not clean.
 *
 * @module services/canvas/canvas-read-marks
 */
import path from 'node:path';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import type { UiCanvasContent } from '@dorkos/shared/schemas';

/**
 * Where an answer says its words came from: the key `DORKOS_TOOL_READS` reads
 * (`core/capabilities/dorkos-tool-reads.ts`, `READ_MARK`), registered so this domain needs no import.
 */
const READ_MARK = Symbol.for('dorkos.readMark');

/** Content kinds whose words are the row's own, written by whoever wrote it. */
const WRITTEN_KINDS: ReadonlySet<string> = new Set(['markdown', 'json', 'widget']);

/** Content kinds that show a page from somewhere: what the page says. */
const PAGE_KINDS: ReadonlySet<string> = new Set(['url', 'browser', 'mcp_app']);

/** Content kinds that show a picture, a document or a file, from wherever its `src` or path is. */
const SHOWN_KINDS: ReadonlySet<string> = new Set([
  'image',
  'pdf',
  'file',
  'model3d',
  'audio',
  'video',
  'csv',
  'diff',
]);

/** One recorded write: who wrote the version, and its writer chat's sources (`[]` clean). */
interface RecordedWrite {
  writer: string;
  rev: number;
  /** The writing chat's sources when it held outside words, `[]` when it held none, else `null`. */
  sources: readonly ReadMarkSource[] | null;
  /** What the writing chat's saved record named, for a reader's own; absent when not known. */
  saved?: readonly ReadMarkSource[];
  /** How many writes in a row, this one last, this writer recorded clean. */
  cleanRun: number;
}

/** Each document's recorded version, by whom: `scope\0documentId` → the write. */
const writes = new Map<string, RecordedWrite>();

/**
 * Every content revision each document had since it was opened, as the canvas service published
 * it: who wrote each, and how many there were. `unknownPast` when its opening was not seen here.
 */
const revisions = new Map<string, { authors: Set<string>; count: number; unknownPast: boolean }>();

/** Whether a writing chat held outside words when it wrote; set by the boot. */
let writerHolds: ((sessionId: string) => boolean) | undefined;

/** Where a writer chat's words came from, as a read of it passes them on; set by the boot. */
let writerSources: ((sessionId: string) => readonly ReadMarkSource[] | undefined) | undefined;

/** What a writer chat's saved record passes on; set by the boot. */
let writerRecord: ((sessionId: string) => readonly ReadMarkSource[]) | undefined;

/** The source of a file in a folder of outside files, `null` for any other file; set by the boot. */
let filePlace: ((file: string) => ReadMarkSource | null) | undefined;

const keyOf = (scope: string, documentId: string) => `${scope}\0${documentId}`;

/** How many documents' writes are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/**
 * Hand in how to tell whether a writing chat held outside words (the turn record's own rule for
 * words a chat sends on). Called once by each boot.
 *
 * @param next - The check, or `undefined` to forget it: then every write holds.
 */
export function setCanvasWriterHolds(next: ((sessionId: string) => boolean) | undefined): void {
  writerHolds = next;
}

/**
 * Hand in where a writing chat's words came from, as a read of that chat passes them on (the rule
 * a room post records its writers by), so a read in a team-only room passes them on. Called once
 * by each boot; with none handed in, a write whose chat holds outside words is unrecorded.
 *
 * @param next - The sources, `[]` for the team's words alone.
 */
export function setCanvasWriterSources(
  next: ((sessionId: string) => readonly ReadMarkSource[] | undefined) | undefined
): void {
  writerSources = next;
}

/**
 * Hand in what a writing chat's saved record passes on, kept with each write for its readers' own
 * records: it marks nobody. Called once by each boot; with none handed in, none is kept.
 *
 * @param next - The record's sources.
 */
export function setCanvasWriterRecord(
  next: ((sessionId: string) => readonly ReadMarkSource[]) | undefined
): void {
  writerRecord = next;
}

/**
 * Hand in how to tell a file in a folder of outside files (temp, Downloads, room attachments) from
 * any other, as a runtime's file read names it. Called once by each boot; with none handed in,
 * every file document's source is unknown.
 *
 * @param next - The file's source when it is in such a folder, `null` when it is not.
 */
export function setCanvasFilePlace(
  next: ((file: string) => ReadMarkSource | null) | undefined
): void {
  filePlace = next;
}

/**
 * Record who wrote a canvas document's current version, and where their chat's outside words came
 * from then: none, its sources, or unrecorded. Called by the agent write paths after a write applied; a write it never sees leaves the
 * document marking.
 *
 * @param write.scope - The document's canvas scope.
 * @param write.documentId - The document.
 * @param write.rev - The version the write produced.
 * @param write.writer - The writing author id, as the document records it.
 * @param write.sessionId - The writing chat, from the verified caller.
 * @param write.action - The canvas verb: a close forgets the document.
 */
export function noteCanvasWrite(write: {
  scope: string;
  documentId: string;
  rev: number;
  writer: string;
  sessionId: string;
  action: string;
}): void {
  const key = keyOf(write.scope, write.documentId);
  const before = writes.get(key);
  writes.delete(key);
  if (write.action === 'close_canvas') {
    revisions.delete(key);
    return;
  }
  let sources: readonly ReadMarkSource[] | null;
  try {
    // The sources a read of the chat passes on are the whole rule when the boot handed them in:
    // empty only for the team's words alone. Without them, a chat that holds outside words names
    // no source: unknown, never clean.
    const given = writerSources?.(write.sessionId);
    const holds =
      given === undefined && (writerHolds === undefined || writerHolds(write.sessionId));
    sources = given !== undefined ? [...given] : holds ? null : [];
  } catch {
    sources = null;
  }
  const clean = sources?.length === 0;
  const run = clean && before?.writer === write.writer ? before.cleanRun + 1 : clean ? 1 : 0;
  const saved = writerRecord?.(write.sessionId);
  writes.set(key, {
    writer: write.writer,
    rev: write.rev,
    sources,
    ...(saved ? { saved } : {}),
    cleanRun: run,
  });
  while (writes.size > MEMORY) writes.delete(writes.keys().next().value!);
}

/**
 * Hear one revision of a document as the canvas service publishes it, whoever wrote it: an agent,
 * a person, a guest, a mini app. Only a change of its words counts; a pin or a move to the front
 * leaves them as they were.
 *
 * @param scope - The document's canvas scope.
 * @param document - The document as published.
 * @param change - Which write produced it.
 */
export function noteCanvasRevision(
  scope: string,
  document: Pick<CanvasDocument, 'id' | 'lastTouchedBy'>,
  change: 'opened' | 'updated' | 'activated' | 'pinned' | undefined
): void {
  if (change !== 'opened' && change !== 'updated') return;
  const key = keyOf(scope, document.id);
  const seen = change === 'opened' ? undefined : revisions.get(key);
  const next = seen ?? { authors: new Set<string>(), count: 0, unknownPast: change !== 'opened' };
  next.authors.add(document.lastTouchedBy);
  next.count += 1;
  revisions.delete(key);
  revisions.set(key, next);
  while (revisions.size > MEMORY) revisions.delete(revisions.keys().next().value!);
}

/**
 * Whether a document's words are all the reader's own, written clean: every revision since it was
 * opened was the reader's, each recorded from a chat that held no outside words, the current one
 * last. A revision by anyone else, one no write recorded, or an opening this process did not see
 * fails it.
 *
 * @param document - The document read.
 * @param reader - The reader's author id, as documents in this scope record authors.
 */
export function canvasOwnCleanWords(
  document: Pick<CanvasDocument, 'scope' | 'id' | 'rev'>,
  reader: string
): boolean {
  const key = keyOf(document.scope, document.id);
  const recorded = writes.get(key);
  const seen = revisions.get(key);
  return (
    recorded !== undefined &&
    recorded.rev === document.rev &&
    recorded.writer === reader &&
    recorded.sources?.length === 0 &&
    seen !== undefined &&
    !seen.unknownPast &&
    seen.authors.size === 1 &&
    seen.authors.has(reader) &&
    recorded.cleanRun === seen.count
  );
}

/**
 * Forget a document's recorded write, when it leaves the table by any path.
 *
 * @param scope - The document's canvas scope.
 * @param documentId - The document.
 */
export function forgetCanvasWrite(scope: string, documentId: string): void {
  writes.delete(keyOf(scope, documentId));
  revisions.delete(keyOf(scope, documentId));
}

/** Whether content shows something from a web address. */
function showsRemote(content: UiCanvasContent): boolean {
  if (PAGE_KINDS.has(content.type)) return true;
  const src = (content as { src?: unknown }).src;
  return typeof src === 'string' && /^https?:/i.test(src);
}

/** A document, as far as the check reads it. */
type ReadDocument = Pick<CanvasDocument, 'scope' | 'id' | 'rev' | 'content' | 'openedBy'>;

/**
 * Where a document's words come from by what it is: a page, an app's screen, a picture from the
 * web or a file in a folder of outside files carries that source (`outside`); a kind the canvas
 * does not know, or a file nobody could place, carries an unknown one; anything else is the words
 * of whoever wrote it (`writer`, with `file` when a file's text is read now), judged as a room
 * post is. A relative path is judged where the
 * document's row says it was resolved, as its read reads it; with no such folder it is unknown.
 * Never throws.
 *
 * @param document - The document read.
 * @param tool - The tool that read it, for the source.
 * @param folder - The folder the row resolved a relative path against, when it has one.
 */
export function canvasContentSource(
  document: Pick<CanvasDocument, 'content'>,
  tool: string,
  folder?: string | null
): { from: 'outside'; source: ReadMarkSource } | { from: 'writer'; file?: true } {
  const unknown = { from: 'outside', source: { kind: 'unknown', tool } } as const;
  try {
    const content = document.content as UiCanvasContent & { src?: unknown; sourcePath?: unknown };
    if (content.type === 'mcp_app') {
      const server = content.serverName;
      return { from: 'outside', source: { kind: 'mcp', tool, ...(server ? { server } : {}) } };
    }
    if (content.type === 'url' || content.type === 'browser') {
      return { from: 'outside', source: webSource(content.url, tool) };
    }
    if (!WRITTEN_KINDS.has(content.type) && !SHOWN_KINDS.has(content.type)) return unknown;
    const src = typeof content.src === 'string' ? content.src : undefined;
    if (src && /^https?:/i.test(src)) return { from: 'outside', source: webSource(src, tool) };
    const named =
      typeof content.sourcePath === 'string'
        ? content.sourcePath
        : src && !/^data:/i.test(src)
          ? src
          : undefined;
    if (named === undefined) return { from: 'writer' };
    // Only `~` and `~/…` name the home folder, as `expandTilde` reads them; `~notes.md` is a name.
    const absolute = path.isAbsolute(named) || named === '~' || named.startsWith('~/');
    if (!absolute && !folder) return unknown;
    const file = absolute ? named : path.resolve(folder!, named);
    const placed = filePlace ? filePlace(file) : unknown.source;
    return placed
      ? { from: 'outside', source: { ...placed, tool } }
      : { from: 'writer', file: true };
  } catch {
    return unknown;
  }
}

/** A page's source, with its host when the address names one. */
function webSource(url: string, tool: string): ReadMarkSource {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host ? { kind: 'web', tool, host } : { kind: 'web', tool };
  } catch {
    return { kind: 'web', tool };
  }
}

/**
 * The write recorded for a document's current version: who wrote it, and where the writing chat's
 * words came from (`[]` when it held none, `null` when that was not recorded). `undefined` when no
 * write of this version was recorded (a person's, a mini app's, one from before a restart).
 *
 * @param document - The document read.
 */
export function canvasRecordedWrite(
  document: Pick<CanvasDocument, 'scope' | 'id' | 'rev'>
): Pick<RecordedWrite, 'writer' | 'sources' | 'saved'> | undefined {
  const recorded = writes.get(keyOf(document.scope, document.id));
  return recorded?.rev === document.rev
    ? { writer: recorded.writer, sources: recorded.sources, saved: recorded.saved }
    : undefined;
}

/**
 * Where reading this document's words would mark the reader from, or `null` when they are the
 * reader's own, written clean.
 *
 * @param document - The document read.
 * @param reader - The reader's author id, as documents in this scope record authors.
 * @param tool - The tool that read it, for the mark's source.
 */
export function canvasReadMark(
  document: ReadDocument,
  reader: string,
  tool: string
): ReadMarkSource | null {
  const { content } = document;
  if (showsRemote(content)) return { kind: 'web', tool };
  const fromFile = (content as { sourcePath?: unknown }).sourcePath !== undefined;
  if (!WRITTEN_KINDS.has(content.type) || fromFile || document.openedBy !== undefined) {
    return { kind: 'dorkos-tool', tool };
  }
  return canvasOwnCleanWords(document, reader) ? null : { kind: 'dorkos-tool', tool };
}

/**
 * Tag a canvas read's answer with where its words came from: the first document that marks, or
 * `null` when every one is the reader's own, written clean.
 *
 * @param answer - What the read hands back.
 * @param documents - The documents whose words it carries.
 * @param reader - The reader's author id, as documents in this scope record authors.
 * @param tool - The tool that read them.
 * @returns The same answer, tagged.
 */
export function withCanvasReadMark<T extends object>(
  answer: T,
  documents: readonly ReadDocument[],
  reader: string,
  tool: string
): T {
  let source: ReadMarkSource | null = null;
  for (const document of documents) {
    source = canvasReadMark(document, reader, tool);
    if (source) break;
  }
  Object.defineProperty(answer, READ_MARK, { value: source, enumerable: false });
  return answer;
}

/**
 * Forget every recorded write.
 *
 * @internal Exported for testing.
 */
export function resetCanvasWriteMarks(): void {
  writes.clear();
  revisions.clear();
}
