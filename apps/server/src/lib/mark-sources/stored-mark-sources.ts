/**
 * How a carried hold's sources are stored on a chat message row and read back (spec `fewer-asks`
 * §8.2, §8.2.1 option 1). The receiver judges trust when it checks the hold, so a row keeps what
 * the trusted-source check matches on: a connection's id; a command's or page's host, repo and
 * whether it reached that host or repo alone; a file's place and real path. Nothing else: never a
 * tool's name, a command, a URL or text read.
 *
 * Read back strictly. A stored source with a field it could not have, a field of the wrong shape,
 * or a kind it does not know does not parse, and one that does not parse leaves the whole set
 * unrecorded, which holds (condition 2). A row from before this kept the kind alone, which parses
 * and blocks everything but C's own connector, since no trusted entry matches a bare kind.
 *
 * The same form is what a room post keeps of its writer chats' sources (`room_entries.writer_sources`,
 * spec `fewer-asks` §8.2.1), where an empty list is a known clean post and anything that does not
 * read back is unknown.
 *
 * @module server/lib/mark-sources/stored-mark-sources
 */
import { z } from 'zod';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';

/** The most sources one row stores; a sender past it stores the kinds alone, then none. */
const MAX_CARRIED_SOURCES = 64;

/** A host as a source names it: lowercase letters, digits, dots and dashes, and a port. */
const Host = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/);

/** `owner/name` on a code host. */
const Repo = z.string().regex(/^[\w.-]{1,100}\/[\w.-]{1,100}$/);

/** A real path: absolute, bounded, with no `..` piece and no control character. */
const RealPath = z
  .string()
  .max(1024)
  .startsWith('/')
  .refine((value) => ![...value].some((char) => char.charCodeAt(0) < 0x20))
  .refine((value) => !value.split('/').includes('..'));

/** One stored source, by kind, with only the fields that kind may store. */
const StoredSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('connector'),
    connectionId: z.string().regex(/^[\w:.-]{1,200}$/),
  }),
  z.strictObject({
    kind: z.literal('shell-network'),
    host: Host.optional(),
    repo: Repo.optional(),
    soleHost: z.literal(true).optional(),
    soleRepo: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('web'),
    host: Host.optional(),
    soleHost: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('file-place'),
    place: z.enum(['temp', 'own-folder-in-temp', 'downloads', 'room-attachments']).optional(),
    path: RealPath.optional(),
  }),
  z.strictObject({
    kind: z.enum(['mcp', 'room', 'chat', 'memory', 'dorkos-tool', 'unknown']),
  }),
]);

/** A source as a row stores it: what trust matches on, and nothing else. */
function storedForm(source: ReadMarkSource): Record<string, unknown> {
  switch (source.kind) {
    case 'connector':
      return { kind: source.kind, connectionId: source.connectionId };
    case 'shell-network':
      return {
        kind: source.kind,
        ...(source.host ? { host: source.host.toLowerCase() } : {}),
        ...(source.repo ? { repo: source.repo } : {}),
        ...(source.soleHost === true ? { soleHost: true } : {}),
        ...(source.soleRepo === true ? { soleRepo: true } : {}),
      };
    case 'web':
      return {
        kind: source.kind,
        ...(source.host ? { host: source.host.toLowerCase() } : {}),
        ...(source.soleHost === true ? { soleHost: true } : {}),
      };
    case 'file-place':
      return {
        kind: source.kind,
        ...(source.place ? { place: source.place } : {}),
        // A room attachment's path decides nothing (no trusted entry covers one), and kept it would
        // let a later read take it for a fresh read of that file.
        ...(source.path && source.place !== 'room-attachments' ? { path: source.path } : {}),
      };
    default:
      return { kind: source.kind };
  }
}

/** Each stored form once, in order, keeping only what reads back. */
function distinctStored(forms: Record<string, unknown>[]): Record<string, unknown>[] {
  const valid = forms.map((form) => (StoredSourceSchema.safeParse(form).success ? form : null));
  // A source this build cannot store faithfully keeps its kind alone, which blocks.
  const kept = valid.map((form, i) => form ?? { kind: forms[i]!.kind });
  return [...new Map(kept.map((form) => [JSON.stringify(form), form])).values()];
}

/**
 * The sources a row stores for a hold, de-duplicated before the cap: each as trust matches it, or,
 * past {@link MAX_CARRIED_SOURCES}, by kind alone (which blocks anything but C), or `undefined`
 * when even that does not fit, which stores a bare hold.
 *
 * @param sources - The sending chat's ever-read set.
 */
export function storedSources(sources: readonly ReadMarkSource[]): object[] | undefined {
  const full = distinctStored(sources.map(storedForm));
  if (full.length <= MAX_CARRIED_SOURCES) return full;
  // Seventy hosts read are one `web` source beside a connection, never a bare hold.
  const kinds = distinctStored(
    sources.map((source) =>
      source.kind === 'connector' ? storedForm(source) : { kind: source.kind }
    )
  );
  return kinds.length <= MAX_CARRIED_SOURCES ? kinds : undefined;
}

/**
 * The sources a stored hold names, read back, or `undefined` when they can't all be: not a list, an
 * empty one, past the cap, or any entry that does not parse (§8.2, condition 2).
 *
 * @param stored - The hold's stored `sources`.
 */
export function parseStoredSources(stored: unknown): readonly ReadMarkSource[] | undefined {
  if (!Array.isArray(stored) || stored.length === 0 || stored.length > MAX_CARRIED_SOURCES) {
    return undefined;
  }
  const sources: ReadMarkSource[] = [];
  for (const value of stored) {
    const parsed = StoredSourceSchema.safeParse(value);
    if (!parsed.success) return undefined;
    sources.push(parsed.data as ReadMarkSource);
  }
  return sources;
}

/** The longest a room post's stored sources may be; past it the post stores an unknown source. */
const MAX_WRITER_SOURCES_CHARS = 16_384;

/** A source nobody could name. */
const UNKNOWN: ReadMarkSource = Object.freeze({ kind: 'unknown' });

/** What a room post stores when its writers' sources are unknown: one unknown source. */
export const UNKNOWN_WRITER_SOURCES = '[{"kind":"unknown"}]';

/** What a room post from outside the team stores: the room's stranger source. */
export const STRANGER_WRITER_SOURCES = '[{"kind":"room"}]';

/**
 * A room post's writer sources as its row stores them (`room_entries.writer_sources`): `'[]'` for
 * a known clean post, the stored list, or {@link UNKNOWN_WRITER_SOURCES} when they don't fit.
 *
 * @param sources - Where the words of the chats that wrote the post came from.
 */
export function storedWriterSources(sources: readonly ReadMarkSource[]): string {
  if (sources.length === 0) return '[]';
  const stored = storedSources(sources);
  const text = stored === undefined ? undefined : JSON.stringify(stored);
  return text !== undefined && text.length <= MAX_WRITER_SOURCES_CHARS
    ? text
    : UNKNOWN_WRITER_SOURCES;
}

/**
 * A room post's stored writer sources read back: `[]` for a known clean post, the list, or
 * `undefined` when they can't be read (NULL, too long, not JSON, or any entry that doesn't parse),
 * which a reader counts as an unknown source.
 *
 * @param stored - The row's `writer_sources`.
 */
export function parseWriterSources(
  stored: string | null | undefined
): readonly ReadMarkSource[] | undefined {
  if (typeof stored !== 'string' || stored.length > MAX_WRITER_SOURCES_CHARS) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return undefined;
  }
  if (Array.isArray(value) && value.length === 0) return [];
  return parseStoredSources(value);
}

/**
 * What a room post stores after its text or files change: the union of what it held and the
 * editing turn's sources, never a replacement. An edit whose sources nobody knows, or a post whose
 * old sources don't read back, adds an unknown source.
 *
 * @param old - The row's `writer_sources` before the edit.
 * @param editing - Where the editing turn's words came from, or `undefined` when nobody knows.
 */
export function editedWriterSources(
  old: string | null | undefined,
  editing: readonly ReadMarkSource[] | undefined
): string {
  return storedWriterSources([
    ...(parseWriterSources(old) ?? [UNKNOWN]),
    ...(editing ?? [UNKNOWN]),
  ]);
}
