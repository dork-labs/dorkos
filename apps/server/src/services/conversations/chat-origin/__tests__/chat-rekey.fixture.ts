/**
 * Wire a rekey's `chat_rekeyed` record to the real writers over a test's
 * database, as startup does: a facts sink that takes records (keeping the
 * test's own sink, if it set one), the space side's re-key writer, and its
 * settle. A required rekey refuses without them (security S3).
 */
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { onTestFinished } from 'vitest';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { wireChatRekey } from '../../../../startup/space-views.js';
import { createRunBackgroundWork } from '../../../runs/run-background-work.js';
import { RunStore } from '../../../runs/run-store.js';
import { mintLocalRecordFrom } from '../../../runs/records/from.js';
import { createRecordWriters, setRecordPorts } from '../../../runs/records/index.js';
import { setChatRekeySettled } from '../../../session/origin/rekey-moves.js';
import {
  setTurnFactsSink,
  turnFacts,
  type TurnFactsSink,
} from '../../../session/turn-port/facts.js';

/**
 * Wire the re-key writer over `db`.
 *
 * @param db - The database the rekey writes.
 * @returns Puts back the sink the test had and unregisters the writer.
 */
export function wireChatRekeyForTest(db: Db): () => void {
  const store = new RunStore(db, { epoch: '01CHATREKEYTEST00000000000' });
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  const previous = turnFacts();
  const from = mintLocalRecordFrom();
  setTurnFactsSink({
    report: (fact) => previous?.report(fact),
    dispatcher: previous?.dispatcher ?? ({} as TurnFactsSink['dispatcher']),
    record: (record) => void writers.write(record, from),
    takes: (kind) => writers.takes(kind),
  });
  wireChatRekey(db);
  return () => {
    setTurnFactsSink(previous);
    setRecordPorts({ chatRekeyed: undefined });
    setChatRekeySettled(undefined);
  };
}

/**
 * A fresh database for the running test, set on the runtime registry and wired
 * for re-key records as boot does; both are undone when the test finishes.
 */
export function rekeyTestDb(): Db {
  const db = createTestDb();
  runtimeRegistry.setDb(db);
  onTestFinished(wireChatRekeyForTest(db));
  return db;
}
