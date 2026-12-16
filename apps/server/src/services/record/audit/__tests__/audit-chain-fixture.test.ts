/**
 * A chain written before the member mark existed (spec `member-checks` §7.2, Security's
 * condition 2 for G5) still verifies. `fixtures/audit-chain-before-member-mark.json` holds
 * the stored rows of five events written by this code before the change, committed as
 * written and never regenerated: a reader that changed what a row's hash covers for a row
 * with no mark would fail here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents } from '@dorkos/db';
import { AuditLog, GENESIS_HASH, computeAuditHash } from '../audit-log.js';

type StoredRow = typeof auditEvents.$inferInsert & { seq: number; hash: string; prevHash: string };

const ROWS = JSON.parse(
  readFileSync(new URL('./fixtures/audit-chain-before-member-mark.json', import.meta.url), 'utf-8')
) as StoredRow[];

describe('an audit chain written before the member mark', () => {
  it('reproduces every stored hash from its own columns', () => {
    // Purpose: fails if the hash of a row with no mark covered anything new.
    expect(ROWS).toHaveLength(5);
    expect(ROWS[0]!.prevHash).toBe(GENESIS_HASH);
    for (const row of ROWS) {
      const { hash, ...rest } = row;
      expect(computeAuditHash(rest as Parameters<typeof computeAuditHash>[0])).toBe(hash);
    }
  });

  it('verifies end to end once loaded into a database as it was stored', () => {
    // Purpose: fails if today's log could no longer verify an old database's chain.
    const db = createTestDb();
    for (const row of ROWS) db.insert(auditEvents).values(row).run();
    const last = ROWS.at(-1)!;
    expect(new AuditLog(db).verify()).toEqual({
      ok: true,
      checked: 5,
      lastSeq: last.seq,
      lastHash: last.hash,
    });
  });
});
