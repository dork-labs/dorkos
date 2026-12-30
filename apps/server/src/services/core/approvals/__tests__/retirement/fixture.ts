/** Owned file SQLite and real approval/fan-out lifecycle, never a mocked service result. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { approvals, createDb, eq, runMigrations, type Db } from '@dorkos/db';
import { ApprovalService, type ApprovalTicket } from '../../approval-service.js';
import type { ApprovalRow } from '../../approval-card.js';
import { eventFanOut } from '../../../event-fan-out.js';

/** Actual services and reopenable owned storage, without leaking inferred schema-module types. */
export interface RetirementFixture {
  file: string;
  readonly db: Db;
  readonly service: ApprovalService;
  expired: string[];
  row(id: string): ApprovalRow;
  ask(capabilityId: string, inputHash: string): ApprovalTicket;
  reopen(): void;
  close(): Promise<void>;
}

/** Shared real-service fixture for exact obsolete-action retirement cases. */
export async function retirementFixture(): Promise<RetirementFixture> {
  const root = await mkdtemp(path.join(tmpdir(), 'renamed-approvals-'));
  const file = path.join(root, 'owned.sqlite');
  const cleanup: Array<() => unknown | Promise<unknown>> = [
    () => rm(root, { recursive: true, force: true }),
  ];
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return (closing ??= (async () => {
      const errors: unknown[] = [];
      for (const action of cleanup.splice(0).reverse()) {
        try {
          await action();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length)
        throw new AggregateError(errors, 'Owned retirement fixture cleanup failed');
    })());
  }
  try {
    let db: Db = createDb(file);
    cleanup.push(() => db.$client.close());
    runMigrations(db);
    let service = new ApprovalService(db);
    const expired: string[] = [];
    cleanup.push(
      eventFanOut.subscribe((name, data) => {
        if (name !== 'approval_resolved' || typeof data !== 'object' || data === null) return;
        if (
          'outcome' in data &&
          data.outcome === 'expired' &&
          'approvalId' in data &&
          typeof data.approvalId === 'string'
        )
          expired.push(data.approvalId);
      })
    );
    return {
      file,
      get db() {
        return db;
      },
      get service() {
        return service;
      },
      expired,
      row(id) {
        const row = db.select().from(approvals).where(eq(approvals.id, id)).get();
        if (!row) throw new Error('Actual approval row missing');
        return row;
      },
      ask(capabilityId, inputHash) {
        return service.request({
          wholeRequest: { arguments: {} },
          capabilityId,
          inputHash,
          summary: 'Owned approval retirement test',
        });
      },
      reopen() {
        db.$client.close();
        db = createDb(file);
        service = new ApprovalService(db);
      },
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Owned retirement fixture setup failed', {
        cause: cleanupError,
      });
    }
    throw error;
  }
}
