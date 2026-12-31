/**
 * What set a turn's outsider mark (spec `fewer-asks` §5.1). The types live in
 * `@dorkos/shared/computer-records`; this adds what the space's gates read from a source.
 *
 * @module services/core/turn-power/mark-record/mark-source
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';

export type {
  MarkRecordSource,
  MarkStartKind,
  ReadMarkSource,
} from '@dorkos/shared/computer-records';

/**
 * The source of a read that names none: never one connected account's, so it always asks.
 *
 * @internal Exported for testing.
 */
export const UNKNOWN_READ_SOURCE: ReadMarkSource = Object.freeze({ kind: 'unknown' });

/**
 * One key per distinct source for the gates, so a source read twice is kept once:
 * `connector:<id>`, or the kind.
 *
 * @param source - The source.
 */
export function sourceKey(source: ReadMarkSource): string {
  return source.kind === 'connector' ? `connector:${source.connectionId}` : source.kind;
}

/**
 * One key per source a carried hold's row names (spec `fewer-asks` §8.2, condition 4): a
 * connection by its id, a shell command or page by the host it reached alone (and a command's
 * `owner/name`), anything else by its kind. Names only: never a path, a tool's arguments or text.
 *
 * @param source - The source.
 */
export function carriedSourceKey(source: ReadMarkSource): string {
  if (source.kind === 'connector') return sourceKey(source);
  if ((source.kind === 'web' || source.kind === 'shell-network') && source.host) {
    const repo = source.kind === 'shell-network' && source.repo ? `/${source.repo}` : '';
    return `${source.kind}:${source.host.toLowerCase()}${repo}`;
  }
  return source.kind;
}

/** The most sources one chat's ever-read set keeps; past it, the set holds an unknown one. */
export const EVER_SOURCES_MAX = 256;

/** The fields of a source that trust or a carried hold reads; the rest (a tool's name) never split one. */
const EVER_KEY_FIELDS = [
  'kind',
  'connectionId',
  // Two places inside one account are two sources: a read proven in a trusted team never hides
  // a read of the same account that proved none.
  'scope',
  'host',
  'repo',
  'soleHost',
  'soleRepo',
  'server',
  'endpoint',
  'place',
  'path',
  // Two rooms' words are two sources, and neither is a room read that names no room.
  'roomId',
] as const;

/**
 * One key per source wherever trust may judge it (a turn's reads, the ever-read set, a carried
 * start): the fields trust or a carried hold can read, so two hosts are two sources. A trusted
 * host read first never hides an untrusted one read after it (spec `fewer-asks` §8.2.1).
 *
 * @param source - The source.
 */
export function sourceIdentity(source: ReadMarkSource): string {
  const fields = source as unknown as Record<string, unknown>;
  return JSON.stringify(EVER_KEY_FIELDS.map((name) => fields[name] ?? null));
}

/**
 * A source as a chat's saved record keeps it: the fields {@link sourceIdentity} reads and nothing
 * else, so a tool's name never reaches the row.
 *
 * @param source - The source.
 */
export function savedSourceOf(source: ReadMarkSource): ReadMarkSource {
  const fields = source as unknown as Record<string, unknown>;
  return Object.fromEntries(
    EVER_KEY_FIELDS.flatMap((name) => (fields[name] === undefined ? [] : [[name, fields[name]]]))
  ) as unknown as ReadMarkSource;
}
