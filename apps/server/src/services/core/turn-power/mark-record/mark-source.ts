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
