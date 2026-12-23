import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDb,
  extensionStartReceipts,
  runMigrations,
  sessionMetadata,
  type Db,
} from '@dorkos/db';
import {
  bindSessionWrite,
  snapshotBindingBirth,
  type BindingBirth,
} from '../../bind-session-write.js';
import { ExtensionStartReceipts, type VerifiedExtensionStart } from '../receipt.js';
// The required room launches the birth write re-reads, as the server's boot loads them (C19).
import '../../../../rooms/reseat/required-launch-store.js';

const start: VerifiedExtensionStart = {
  spaceId: 'fixture-space',
  computerId: 'fixture-computer',
  extensionId: 'fixture-extension',
  sessionId: 'fixture-chat',
  runId: 'fixture-run',
  attempt: 1,
  generation: 'fixture-generation',
};

let directory: string;
let db: Db;
let owner: ExtensionStartReceipts;

function open() {
  db = createDb(join(directory, 'fixture.db'));
  runMigrations(db);
  owner = new ExtensionStartReceipts(db, start);
}

function reopen() {
  db.$client.close();
  open();
}

function bind(birth: BindingBirth | undefined) {
  return bindSessionWrite(
    db,
    start.sessionId,
    'opencode',
    { kind: 'extension-start' },
    undefined,
    {},
    {},
    undefined,
    snapshotBindingBirth(birth)
  );
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'dork-extension-start-'));
  open();
});

afterEach(() => {
  if (db?.$client.open) db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('the destination computer’s extension start receipt', () => {
  it.each(['before offer', 'before bind'] as const)('keeps retirement %s after reopen', (order) => {
    if (order === 'before bind') expect(owner.offer(start)).toBe('offered');
    const birth = owner.binding(start);
    expect(owner.retire(start)).toBe('revoked');

    reopen();
    expect(owner.offer(start)).toBe('revoked');
    expect(owner.offer(start)).toBe('revoked');
    expect(owner.retire(start)).toBe('revoked');
    expect(() => bind(birth)).toThrow('Session birth write refused: source');
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
    expect(db.select().from(extensionStartReceipts).all()).toEqual([
      { ...start, state: 'revoked', firstSend: null, stopReceipt: null },
    ]);
  });

  it('keeps the first metadata and its consumed receipt after reopening before acknowledgement', () => {
    expect(owner.offer(start)).toBe('offered');
    expect(bind(owner.binding(start))).toBe(true);

    reopen();
    expect(owner.retire(start)).toBe('consumed');
    expect(owner.offer(start)).toBe('consumed');
    expect(owner.retire(start)).toBe('consumed');
    expect(() => bind(owner.binding(start))).toThrow('Session birth write refused: metadata');
    expect(db.select().from(sessionMetadata).all()).toEqual([
      expect.objectContaining({
        sessionId: start.sessionId,
        runtime: 'opencode',
        launchOrigin: 'extension-start',
        modelLaunchState: 'pending-v1',
      }),
    ]);
    expect(db.select().from(extensionStartReceipts).all()).toEqual([
      { ...start, state: 'consumed', firstSend: null, stopReceipt: null },
    ]);
  });

  it('recovers withdrawal of an unsent first turn without revoking its chat', () => {
    owner.offer(start);
    const birth = owner.binding(start, () => true);
    bind(birth);
    expect(birth.claimSend?.('other-run')).toBe(false);
    expect(owner.retire(start)).toBe('withdrawn');
    reopen();
    expect(owner.retire(start)).toBe('withdrawn');
    expect(owner.outcome(start)).toBe('consumed');
    expect(db.select().from(sessionMetadata).get()?.sessionId).toBe(start.sessionId);
  });

  it('cannot release a second attempt with a past hold or by reopening', () => {
    owner.offer(start);
    const birth = owner.binding(start, () => true);
    bind(birth);
    const held = birth.claimSend?.(start.runId);
    if (!held) throw new Error('No initial send');
    held();
    expect(birth.claimSend?.(start.runId)).toBeTypeOf('function');
    held();
    reopen();
    expect(owner.binding(start, () => true).claimSend?.(start.runId)).toBe(false);
    expect(owner.retire(start)).toBe('consumed');
  });

  it('keeps the first confirmed Stop only for its consumed attempt', () => {
    const closed = { runtime: 'opencode', outcome: 'closed' } as const;
    owner.offer(start);
    expect(owner.confirmStop(start, closed)).toBeUndefined();
    bind(owner.binding(start));
    expect(owner.confirmStop(start, { ...closed, outcome: 'not-running' })).toBeUndefined();
    expect(owner.confirmStop(start, closed)).toEqual(closed);
    reopen();
    expect(owner.confirmStop(start, { ...closed, outcome: 'acked' })).toEqual(closed);
    for (const change of [
      { generation: 'other' },
      { runId: 'other' },
      { attempt: 2 },
      { computerId: 'other' },
    ]) {
      expect(owner.stopped({ ...start, ...change })).toBeUndefined();
    }
  });

  it('rolls back the metadata when the consume write fails', () => {
    expect(owner.offer(start)).toBe('offered');
    db.$client.exec(`
      CREATE TEMP TRIGGER refuse_fixture_consume
      BEFORE UPDATE OF state ON extension_start_receipts
      WHEN NEW.state = 'consumed' AND EXISTS (
        SELECT 1 FROM session_metadata WHERE session_id = NEW.session_id
      )
      BEGIN SELECT RAISE(ABORT, 'fixture receipt write failed'); END
    `);
    expect(() => bind(owner.binding(start))).toThrow('fixture receipt write failed');

    reopen();
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
    expect(owner.offer(start)).toBe('offered');
    expect(bind(owner.binding(start))).toBe(true);
    expect(owner.retire(start)).toBe('consumed');
  });

  it('does not report an outcome from an enclosing transaction', () => {
    db.transaction(() => {
      expect(() => owner.offer(start)).toThrow('Extension start receipt must own its commit');
      expect(() => owner.retire(start)).toThrow('Extension start receipt must own its commit');
    });
    expect(db.select().from(extensionStartReceipts).all()).toEqual([]);
    expect(owner.retire(start)).toBe('revoked');
  });

  it('does not acknowledge a retirement the database did not write', () => {
    expect(owner.offer(start)).toBe('offered');
    db.$client.exec(`
      CREATE TEMP TRIGGER ignore_fixture_retirement
      BEFORE UPDATE OF state ON extension_start_receipts
      WHEN NEW.state = 'revoked'
      BEGIN SELECT RAISE(IGNORE); END
    `);
    expect(() => owner.retire(start)).toThrow('The extension start retirement was not stored');
    reopen();
    expect(owner.offer(start)).toBe('offered');
    expect(owner.retire(start)).toBe('revoked');
  });

  it('does not let another owner or another generation consume an offered start', () => {
    expect(owner.offer(start)).toBe('offered');
    expect(owner.retire({ ...start, computerId: 'other-computer' })).toBe('conflict');
    expect(owner.retire({ ...start, spaceId: 'other-space' })).toBe('conflict');
    for (const difference of [
      { extensionId: 'other-extension' },
      { runId: 'other-run' },
      { attempt: 2 },
    ]) {
      const wrong = { ...start, ...difference };
      expect(owner.retire(wrong)).toBe('conflict');
      expect(() => bind(owner.binding(wrong))).toThrow('Session birth write refused: source');
    }
    const next = { ...start, generation: 'next-generation' };
    expect(owner.offer(next)).toBe('conflict');
    expect(() => bind(owner.binding(next))).toThrow('Session birth write refused: source');
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
    expect(db.select().from(extensionStartReceipts).all()).toEqual([
      { ...start, state: 'offered', firstSend: null, stopReceipt: null },
    ]);

    expect(owner.retire(start)).toBe('revoked');
    expect(owner.offer(next)).toBe('offered');
    expect(owner.offer(start)).toBe('revoked');
    expect(bind(owner.binding(next))).toBe(true);
  });

  it('does not stamp or consume the offer when an untagged start wrote the metadata', () => {
    expect(owner.offer(start)).toBe('offered');
    expect(bind(undefined)).toBe(true);
    expect(() => bind(owner.binding(start))).toThrow('Session birth write refused: metadata');
    expect(db.select().from(sessionMetadata).get()?.modelLaunchState).toBeNull();
    expect(owner.retire(start)).toBe('revoked');
  });
});
