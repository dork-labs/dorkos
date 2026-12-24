/**
 * The signing keys' audit rows (Security, on W10), through the real audit log:
 * the home signing key made, then loaded once per process; the page stamp key
 * loaded from an existing file, and nothing for one made fresh. Every row
 * names the key by its fingerprint and holds no part of the key.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditEvents } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  HUB_SIGNING_KEY_FILE,
  ensureHubSigningKey,
  loadHubSigningKey,
  resetHubSigningKeyForTests,
} from '../../../services/core/hub/hub-signing-key.js';
import { usePageStampKeyFile } from '../../../services/extensions/step-up/page-stamp.js';
import { wireKeyAudit } from '../key-audit.js';

let home: string;
let rows: () => (typeof auditEvents.$inferSelect)[];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-key-audit-'));
  const db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'test-install', readOwnerAccount: () => null }),
  });
  resetHubSigningKeyForTests();
  wireKeyAudit();
  rows = () => db.select().from(auditEvents).all();
});

afterEach(() => {
  resetAuditTrail();
  resetHubSigningKeyForTests();
  fs.rmSync(home, { recursive: true, force: true });
});

/** Every way the row could hold the key: its PEM body, its raw private and public bytes. */
function keyForms(pem: string): string[] {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const jwk = createPublicKey(pem).export({ format: 'jwk' });
  return [body, body.slice(-32), String(jwk.x)];
}

describe('the signing keys’ audit rows', () => {
  it('records the home key made, then loaded once per process, by fingerprint alone', () => {
    const publicKey = ensureHubSigningKey(home)!;
    const fingerprint = createHash('sha256')
      .update(Buffer.from(publicKey, 'base64url'))
      .digest('hex')
      .slice(0, 16);
    // A restart reads it back: one load row, however often it is read after.
    resetHubSigningKeyForTests();
    wireKeyAudit();
    expect(loadHubSigningKey(home)).toBe(true);
    expect(loadHubSigningKey(home)).toBe(true);
    expect(ensureHubSigningKey(home)).toBe(publicKey);

    expect(rows().map((row) => [row.action, row.targetId, row.visibility])).toEqual([
      ['hub.signing_key.made', fingerprint, 'admins'],
      ['hub.signing_key.loaded', fingerprint, 'admins'],
    ]);
    const pem = fs.readFileSync(path.join(home, HUB_SIGNING_KEY_FILE), 'utf8');
    const written = JSON.stringify(rows());
    for (const form of keyForms(pem)) expect(written).not.toContain(form);
  });

  it('records the page stamp key loaded from an existing file, and nothing for a new one', () => {
    const file = path.join(home, 'step-up', 'page-stamp.key');
    usePageStampKeyFile(file);
    expect(rows()).toEqual([]);

    usePageStampKeyFile(file);
    const key = fs.readFileSync(file);
    expect(rows().map((row) => [row.action, row.visibility])).toEqual([
      ['step_up.page_stamp_key.loaded', 'admins'],
    ]);
    const [row] = rows();
    expect(row!.targetId).toMatch(/^[0-9a-f]{16}$/);
    const written = JSON.stringify(rows());
    for (const form of [key.toString('hex'), key.toString('base64'), key.toString('base64url')]) {
      expect(written).not.toContain(form);
      expect(written).not.toContain(form.slice(0, 16));
    }
  });
});
