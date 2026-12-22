/**
 * Whether reading a canvas document hands the reader outside words (fewer-asks §6), for
 * `rooms.read_canvas` and `ui.read_canvas_document`, each `answer` in `DORKOS_TOOL_READS`: the read
 * tags its answer with what it found, and the registry marks the caller's turn from the tag.
 *
 * A canvas is its members' words, so a document written in the room by the team reads clean. A
 * document reads clean only when all of these hold:
 *
 * - It is a markdown (with no file behind it), json or widget document: its words are the row's.
 *   A url, browser or mcp_app document, and one with a remote `src`, is a page and marks as web.
 *   Every other kind (a file, a diff, a picture or other media) marks.
 * - No mini app opened it.
 * - Its current version was written by the reader itself, from a chat that held no outside words
 *   when it wrote (`noteCanvasWrite`). Every canvas write replaces the whole content, so the current
 *   version is that writer's words alone. Another agent counts as not on the team until owner-made
 *   agents are recorded, and a person's, a guest's or a bridged sender's write is not recorded
 *   here, so those mark too.
 *
 * The record lives in this process: after a restart nothing is recorded, and every document marks
 * until its writer writes it again. Whether a writing chat held outside words is handed in by the
 * boot (`setCanvasWriterHolds`); with none handed in, every write holds. Unknown is not clean.
 *
 * @module services/canvas/canvas-read-marks
 */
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

/** Each document's version written clean, by whom: `scope\0documentId` → writer and rev. */
const cleanWrites = new Map<string, { writer: string; rev: number }>();

/** Whether a writing chat held outside words when it wrote; set by the boot. */
let writerHolds: ((sessionId: string) => boolean) | undefined;

const keyOf = (scope: string, documentId: string) => `${scope}\0${documentId}`;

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
 * Record who wrote a canvas document's current version, and whether their chat held outside words
 * then. Called by the agent write paths after a write applied; a write it never sees leaves the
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
  if (write.action === 'close_canvas') {
    cleanWrites.delete(key);
    return;
  }
  let holds: boolean;
  try {
    holds = writerHolds === undefined || writerHolds(write.sessionId);
  } catch {
    holds = true;
  }
  if (holds) cleanWrites.delete(key);
  else cleanWrites.set(key, { writer: write.writer, rev: write.rev });
}

/**
 * Forget a document's recorded write, when it leaves the table by any path.
 *
 * @param scope - The document's canvas scope.
 * @param documentId - The document.
 */
export function forgetCanvasWrite(scope: string, documentId: string): void {
  cleanWrites.delete(keyOf(scope, documentId));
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
  const clean = cleanWrites.get(keyOf(document.scope, document.id));
  return clean?.writer === reader && clean.rev === document.rev
    ? null
    : { kind: 'dorkos-tool', tool };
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
  cleanWrites.clear();
}
