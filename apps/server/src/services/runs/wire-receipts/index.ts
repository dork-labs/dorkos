/**
 * The run record's receiver for what another computer reports (step W14),
 * composed over the same store, writers and facts sink this Mac's own
 * in-process sink uses, so a report from another computer is written by the
 * same code as one from here, after its own checks (`wire-receiver.ts`).
 *
 * @module services/runs/wire-receipts
 */
import type { Db } from '@dorkos/db';
import type { TurnUsageStore } from '@dorkos/shared/turn-port';
import type { TurnNotices } from '../effects/turn-notices.js';
import { createRecordWriters } from '../records/index.js';
import { createRunBackgroundWork } from '../run-background-work.js';
import { createRemoteFacts, type RemoteFactPorts } from '../remote-runs/remote-facts.js';
import { createRunFactsSink, type HandedStarts } from '../run-facts-sink.js';
import type { RunStore } from '../run-store.js';
import { createWireReceiver, type WireReceiver, type WireReceiverDeps } from './wire-receiver.js';

export type { WireReceiver } from './wire-receiver.js';
export { createWireAsks, refuseRemoteAsks } from './wire-asks.js';

/** The parts of the installed run record the receiver writes through. */
export interface RunRecordParts {
  /** The run store. */
  store: RunStore;
  /** The runs that owe a "finished" notice. */
  notices: TurnNotices;
  /** The turn port's hand-overs. */
  starts: HandedStarts;
  /** The turn usage ledger. */
  usage: TurnUsageStore;
}

/**
 * Open the receiver over the installed run record.
 *
 * @param db - The machine store.
 * @param record - The installed run record's store, notices, hand-overs and usage ledger.
 * @param ports - What the home knows of its computers, for their run facts (W17).
 * @param tell - Told of a computer's reports that came ahead of the home's clock, or too old to keep.
 */
export function createRunWireReceiver(
  db: Db,
  record: RunRecordParts,
  ports: RemoteFactPorts,
  tell: Pick<WireReceiverDeps, 'ahead' | 'tooOld'> = {}
): WireReceiver {
  const { store } = record;
  const sink = createRunFactsSink(store, record.notices, record.starts);
  const work = createRunBackgroundWork(db, store);
  return createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work, store }),
    facts: createRemoteFacts(store, (fact) => sink.report(fact), ports, work),
    usage: record.usage,
    saved: ports.saved,
    marks: ports.unreadMarks,
    ...tell,
  });
}
