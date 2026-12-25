/**
 * This Mac's own record writers, as its in-process facts sink reaches them
 * (spec `computer-side-starts-alone` §5.5, step C23b).
 *
 * The sink (`runs/run-bindings.ts`) loads wherever the run record does, the
 * computer entry included, and the writers are the space's. So the sink holds
 * a slot, and the space side's boot fills it with this ({@link openLocalRecords},
 * `startup/records/record-ports.ts`). This Mac's source is minted here and nowhere else.
 *
 * @module services/runs/records/local-records
 */
import type { OpenLocalRecords } from '../run-bindings.js';
import { mintLocalRecordFrom } from './from.js';
import { createRecordWriters } from './index.js';

/** This computer, as its in-process sink reports records. */
const LOCAL_FROM = mintLocalRecordFrom();

/**
 * Open the writers for what this Mac reports.
 *
 * @param deps - The background work register and the run record.
 */
export const openLocalRecords: OpenLocalRecords = (deps) => {
  const writers = createRecordWriters(deps);
  return {
    record: (record) => void writers.write(record, LOCAL_FROM),
    takes: (kind) => writers.takes(kind),
  };
};
