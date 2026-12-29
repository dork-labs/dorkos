/**
 * What a restored draft of a chat on another computer says (spec
 * `space-computer-contract` §5.2 items 7 and 8; step W17): why its words came
 * back, the name the home gave that computer, and whether the computer said,
 * too late, that the agent did answer them. Read from the draft's own run
 * (its row takes the run's id) when the queue is listed, so nothing is stored
 * twice. The name is the home's own record's, never the computer's words.
 *
 * @module services/runs/remote-runs/remote-drafts
 */
import type { QueuedMessage } from '@dorkos/shared/schemas';
import type { RunStore } from '../run-store.js';
import { hostOfRemoteOwner } from '../wire-receipts/remote-owner.js';
import type { RunEndingDetail } from '../run-types.js';
import type { LateFact } from './remote-facts.js';
import { givenUpOn } from './unsaved-starts.js';

/** What a draft's line reads of its run's ending. */
type DraftDetail = Pick<RunEndingDetail, 'unsavedStarts' | 'cancelledBecause'> & {
  late?: readonly LateFact[];
};

/** The run store's own column reads and writes (`RunStore.frozen`). */
type FrozenRunQueries = RunStore['frozen'];

/**
 * Each restored draft with its line's facts; every other row as it was.
 *
 * @param columns - The run store's own columns.
 * @param rows - A remote chat's rows, as its queue lists them.
 * @param nameOf - The name the home gave a computer, by its `dork:host:` reference.
 */
export function withDraftLines(
  columns: Pick<FrozenRunQueries, 'remoteOf'>,
  rows: QueuedMessage[],
  nameOf: (hostRef: string) => string | undefined
): QueuedMessage[] {
  return rows.map((row) => {
    if (row.restored !== true) return row;
    const run = columns.remoteOf(row.id);
    const detail = detailOf(run?.endingDetail ?? null);
    // A run given up on has no owner any more: its detail names the computer.
    const gaveUp = givenUpOn(detail);
    const host = gaveUp ?? hostOfRemoteOwner(run?.ownerEpoch ?? null);
    const why =
      gaveUp !== null
        ? 'start_failed'
        : run?.ending === 'lost_contact'
          ? 'lost_contact'
          : run?.ending === 'process_died'
            ? 'computer_restarted'
            : null;
    if (!run || host === null || why === null) return row;
    const name = nameOf(host);
    return {
      ...row,
      restoredFrom: { why, ...(name !== undefined ? { computerName: name } : {}) },
      ...(answeredLate(detail) ? { answeredLate: true as const } : {}),
    };
  });
}

/** Whether the run's late facts say its turn did end with an answer. */
function answeredLate({ late }: DraftDetail): boolean {
  return Array.isArray(late) && late.some((f) => f.kind === 'ended' && f.ending === 'completed');
}

/** A run's ending detail, read raw; empty when it cannot be read. */
function detailOf(detail: string | null): DraftDetail {
  if (detail === null) return {};
  try {
    return JSON.parse(detail) as DraftDetail;
  } catch {
    return {};
  }
}
