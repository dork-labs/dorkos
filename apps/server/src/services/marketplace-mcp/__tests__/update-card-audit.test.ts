/**
 * An update card's life in the audit log (DOR-4852): staged, shown, approved,
 * declined or refused, and applied, each row carrying the content hash the
 * card binds (its first 24 digits, which the log keeps), so it can be matched
 * to the exact files a person saw.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents } from '@dorkos/db';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import {
  recordPackageChange,
  recordUpdateCardStep,
} from '../../marketplace/lib/record-package-change.js';
import type { ApprovableUpdate } from '../../marketplace/flows/update-installed.js';
import { recordCardOutcome } from '../tool-update.js';

const HASH = `sha256:${'ab'.repeat(32)}`;
/** The log hides 32+ hex digits, so a row keeps the hash's first 24. */
const SHOWN = `sha256:${'ab'.repeat(12)}`;

const UPDATE: ApprovableUpdate = {
  packageName: 'my-notes',
  installPath: '/home/.dork/plugins/my-notes',
  type: 'plugin',
  scope: 'global',
  installedVersion: '1.0.0',
  latestVersion: '1.1.0',
  disclosed: null,
  contentHash: HASH,
};

let db: ReturnType<typeof createTestDb>;

beforeEach(() => {
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
});

afterEach(() => resetAuditTrail());

/** Every row so far: its action, and whether it carries the hash. */
function rows() {
  return db
    .select()
    .from(auditEvents)
    .all()
    .map((row) => [row.action, JSON.stringify(row).includes(SHOWN)]);
}

describe('update card audit rows', () => {
  it('records staged, shown, approved and applied, each with the hash', () => {
    recordUpdateCardStep('staged', [UPDATE], { outsideWords: true });
    recordCardOutcome({ status: 'pending', token: 't', approvalId: 'a1' }, false, [UPDATE], true);
    recordCardOutcome({ status: 'approved' }, true, [UPDATE], true);
    recordPackageChange({
      kind: 'updated',
      name: 'my-notes',
      before: { version: '1.0.0' },
      after: { version: '1.1.0', contentHash: HASH },
    });
    expect(rows()).toEqual([
      ['marketplace.update_staged', true],
      ['marketplace.update_shown', true],
      ['marketplace.update_approved', true],
      ['marketplace.updated', true],
    ]);
  });

  it('records a stale token’s new card as staged and shown again, and a person’s no', () => {
    recordCardOutcome({ status: 'pending', token: 't', approvalId: 'a1' }, true, [UPDATE], false);
    recordCardOutcome(
      { status: 'pending', token: 't2', approvalId: 'a2', reason: 'The files changed.' },
      true,
      [UPDATE],
      false
    );
    recordCardOutcome({ status: 'declined', by: 'person', reason: 'No' }, true, [UPDATE], false);
    expect(rows()).toEqual([
      ['marketplace.update_staged', true],
      ['marketplace.update_shown', true],
      ['marketplace.update_declined', true],
    ]);
  });

  it('never records DorkOS’s own refusal as a person declining', () => {
    recordCardOutcome({ status: 'declined', reason: 'Token expired' }, true, [UPDATE], false);
    expect(rows()).toEqual([['marketplace.update_refused', true]]);
  });
});
