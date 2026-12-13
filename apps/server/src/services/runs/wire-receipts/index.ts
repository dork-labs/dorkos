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
import { createRunFactsSink, type HandedStarts } from '../run-facts-sink.js';
import type { RunStore } from '../run-store.js';
import { createWireReceiver, type WireReceiver } from './wire-receiver.js';

export {
  createWireReceiver,
  TOOL_CALL_RECEIPT_KEEP_MS,
  WIRE_RECEIPT_KEEP_MS,
  type WireCaller,
  type WireReceiver,
  type WireReceiverDeps,
  type WireReport,
} from './wire-receiver.js';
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
 */
export function createRunWireReceiver(db: Db, record: RunRecordParts): WireReceiver {
  const { store } = record;
  const sink = createRunFactsSink(store, record.notices, record.starts);
  return createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    report: (fact) => sink.report(fact),
    usage: record.usage,
  });
}
