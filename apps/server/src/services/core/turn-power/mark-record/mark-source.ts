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
