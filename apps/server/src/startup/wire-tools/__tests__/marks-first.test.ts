/**
 * Whether an answer may go to an agent computer while the home has signed its
 * run no rules yet, as after a restart: only the saved marks can say then.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import type { RunStore } from '../../../services/runs/run-store.js';
import {
  installRemoteRunRules,
  type RemoteRunRules,
} from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { afterItsMarks } from '../marks-first.js';

const ANSWER = { ok: true, output: 'ledger' };
const WITHHELD = { ok: false, code: 'call_answer_withheld' };

let db: Db;
let store: RunStore;
let chat: string;

/** A run of the chat that started; a chat has one live run at most. */
function startedRun(status: 'running' | 'ended' = 'running'): { id: string; sessionId: string } {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, startedAt: new Date().toISOString() })
    .where(eq(turnRuns.id, run.id))
    .run();
  return { id: run.id, sessionId: chat };
}

beforeEach(() => {
  chat = randomUUID();
  db = createTestDb();
  store = installRunRecord(db, { epoch: '01BOOTEPOCH000000000000000', ownerHolds: () => true });
  installRemoteRunRules({ keeps: () => false } as unknown as RemoteRunRules);
});

afterEach(() => {
  installRemoteRunRules(null);
  uninstallRunRecord();
});

describe('an answer after the home restarted, before its run has rules again', () => {
  it('goes out when nothing saved marks the run or its chat', async () => {
    expect(await afterItsMarks(startedRun(), '/projects/prober', ANSWER)).toBe(ANSWER);
  });

  it('is kept back when the mark is only on the run’s row', async () => {
    const run = startedRun();
    store.frozen.addOutsiderMark(run.id);
    // A later run, so the chat's last one carries no mark.
    startedRun('ended');
    expect(await afterItsMarks(run, '/projects/prober', ANSWER)).toMatchObject(WITHHELD);
  });

  it('is kept back when the mark is only on the chat', async () => {
    const run = startedRun();
    store.frozen.addOutsiderMark(startedRun('ended').id);
    expect(await afterItsMarks(run, '/projects/prober', ANSWER)).toMatchObject(WITHHELD);
  });

  it('is kept back when the run’s saved marks cannot be read', async () => {
    const run = startedRun();
    db.update(turnRuns).set({ marks: '{' }).where(eq(turnRuns.id, run.id)).run();
    startedRun('ended');
    expect(await afterItsMarks(run, '/projects/prober', ANSWER)).toMatchObject(WITHHELD);
  });
});
