/**
 * Program claims (DOR-5463) on real stores: the lock, the edges the composition root records
 * (`wireClaimLinks`), the key table the liveness check reads, and the audit trail, over one SQLite
 * database. One row for each of Security's rules that lives below the doors: exclusive inside one
 * owner's claim space only; a program can't release a chat's claim or another program's; a chat
 * can't release a program's; any verified call renews; a lapse ends at the time it lapsed; and a
 * revoked, turned-off or expired key's claims end and can't be renewed. How a removed program
 * reads to the owner is in `reads/__tests__/work-item-programs-read.test.ts`, through the mount.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { apikey, eq, workLinks, workProgramClaims, type Db } from '@dorkos/db';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { liveProgramIds } from '../../core/auth/programs/program-store.js';
import { wireClaimLinks } from '../../../startup/steps/work-graph.js';
import { installWorkLinkStore, uninstallWorkLinkStore } from '../index.js';
import { ProgramClaimService } from '../../conversations/claims/program-claim-service.js';
import {
  CLAIM_IDLE_LIMIT_MS,
  WorkClaimService,
} from '../../conversations/claims/work-claim-service.js';

const TICKET = { kind: 'ticket', id: 'DOR-1234' } as const;
/** Two programs of one owner, and one of another account. */
const NIGHTLY = { accountId: 'owner-1', keyId: 'key-nightly' };
const BACKFILL = { accountId: 'owner-1', keyId: 'key-backfill' };
const VISITOR = { accountId: 'owner-2', keyId: 'key-visitor' };

let db: Db;
let now: number;
let service: ProgramClaimService;
let chats: WorkClaimService;
let unwire: () => void;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** A real key row, as Better Auth stores one. */
function key(id: string, referenceId: string): void {
  const at = new Date(now);
  db.insert(apikey)
    .values({ id, referenceId, key: `hash-${id}`, name: id, createdAt: at, updatedAt: at })
    .run();
}

/** The edges to the ticket, oldest first. */
function edges() {
  return db
    .select()
    .from(workLinks)
    .all()
    .filter((row) => row.toRef === 'DOR-1234')
    .map((row) => [row.fromRef, row.relation, row.recordedAt, row.source]);
}

beforeEach(() => {
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  installWorkLinkStore(db);
  unwire = wireClaimLinks();
  now = Date.parse('2026-11-29T12:00:00.000Z');
  for (const program of [NIGHTLY, BACKFILL, VISITOR]) key(program.keyId, program.accountId);
  service = new ProgramClaimService({
    db,
    now: () => now,
    liveKeys: (ids) => liveProgramIds(db, ids, now),
    audit: recordAudit,
  });
  chats = new WorkClaimService({ db, now: () => now });
});

afterEach(() => {
  unwire();
  uninstallWorkLinkStore();
  resetAuditTrail();
});

describe('one owner’s claim space', () => {
  it('claims, renews with a new note, and says when it lapses', () => {
    const first = service.claim(NIGHTLY, TICKET, 'fixing the login loop');
    expect(first).toMatchObject({
      ok: true,
      renewed: false,
      claim: {
        ref: 'DOR-1234',
        note: 'fixing the login loop',
        lapsesAt: iso(now + CLAIM_IDLE_LIMIT_MS),
      },
      others: [],
    });
    now += 60_000;
    const again = service.claim(NIGHTLY, TICKET);
    expect(again).toMatchObject({
      ok: true,
      renewed: true,
      claim: { note: 'fixing the login loop' },
    });
    // Without a note a re-claim keeps it; an empty one clears it.
    expect(service.claim(NIGHTLY, TICKET, '')).toMatchObject({ claim: { note: null } });
    expect(edges()).toEqual([
      ['dork:program:key-nightly', 'claims', '2026-11-29T12:00:00.000Z', 'claim-tool'],
    ]);
  });

  // Another program's claim and release are refused over HTTP (`program-claim-doors.test.ts`).
  it('releases its own claim, as a released edge at the release’s time', () => {
    // An empty note is no note.
    expect(service.claim(NIGHTLY, TICKET, '')).toMatchObject({ claim: { note: null } });
    now += 60_000;
    expect(service.release(NIGHTLY, TICKET)).toEqual({ ok: true });
    expect(service.release(NIGHTLY, TICKET)).toEqual({ ok: false, code: 'NOT_CLAIMED' });
    expect(edges().at(-1)).toEqual([
      'dork:program:key-nightly',
      'released',
      '2026-11-29T12:01:00.000Z',
      'release-tool',
    ]);
  });
});

describe('across claim spaces', () => {
  it('refuses nothing, and names the other holders only as private spans', () => {
    expect(chats.claim('agent-scout', 'chat-a', 'DOR-1234').ok).toBe(true);
    expect(service.claim(VISITOR, TICKET, 'their note').ok).toBe(true);
    const mine = service.claim(NIGHTLY, TICKET);
    expect(mine).toMatchObject({
      ok: true,
      others: [
        { holder: 'chat', startDay: '2026-11-29', label: 'a chat' },
        { holder: 'program', startDay: '2026-11-29', label: 'a program key' },
      ],
    });
    expect(JSON.stringify(mine)).not.toMatch(/chat-a|visitor|their note|agent-scout/);
  });

  it('never blocks a chat, and the chat’s claim is not a program’s to release', () => {
    service.claim(NIGHTLY, TICKET);
    expect(chats.claim('agent-scout', 'chat-a', 'DOR-1234').ok).toBe(true);
    // A program releasing what only a chat holds in its space: not its own, and the chat keeps it.
    service.release(NIGHTLY, TICKET);
    expect(service.release(NIGHTLY, TICKET)).toEqual({ ok: false, code: 'NOT_YOURS' });
    expect(chats.check('agent-scout')).toHaveLength(1);
  });

  it('can’t be released by a chat: the chat claim space holds no program claim', () => {
    service.claim(NIGHTLY, TICKET);
    expect(chats.release('agent-scout', 'chat-a', 'DOR-1234')).toEqual({
      ok: false,
      code: 'NOT_CLAIMED',
    });
    expect(service.list(NIGHTLY)).toHaveLength(1);
  });
});

describe('time', () => {
  it('stays alive while the program calls: any verified call renews', () => {
    service.claim(NIGHTLY, TICKET);
    now += CLAIM_IDLE_LIMIT_MS - 60_000;
    service.renew(NIGHTLY.keyId);
    now += CLAIM_IDLE_LIMIT_MS - 60_000;
    expect(service.list(NIGHTLY).map((claim) => claim.lapsesAt)).toEqual([iso(now + 60_000)]);
  });

  it('lapses two hours after the last call, ending at that moment, and a late call can’t revive it', () => {
    service.claim(NIGHTLY, TICKET);
    const claimedAt = now;
    now += CLAIM_IDLE_LIMIT_MS + 5 * 60_000;
    service.renew(NIGHTLY.keyId);
    expect(service.list(NIGHTLY)).toEqual([]);
    expect(edges().at(-1)).toEqual([
      'dork:program:key-nightly',
      'released',
      iso(claimedAt + CLAIM_IDLE_LIMIT_MS),
      'lapse-sweep',
    ]);
    // Free again for the owner's other programs.
    expect(service.claim(BACKFILL, TICKET).ok).toBe(true);
  });
});

describe('a key that no longer works', () => {
  // Through `program.revoke` itself: `program-claim-doors.test.ts`. Here, the edge's time.
  it('ends a removed key’s claims now, as a released edge at that time', () => {
    service.claim(NIGHTLY, TICKET);
    db.delete(apikey).where(eq(apikey.id, NIGHTLY.keyId)).run();
    now += 60_000;
    service.endForKey(NIGHTLY.keyId);
    expect(db.select().from(workProgramClaims).all()).toEqual([]);
    expect(edges().at(-1)).toEqual([
      'dork:program:key-nightly',
      'released',
      iso(now),
      'program-removed',
    ]);
  });

  it.each([
    ['turned off', { enabled: false }],
    ['expired', { expiresAt: new Date('2026-11-29T12:00:30.000Z') }],
  ])('ends by the next sweep when its key is %s', (_name, change) => {
    service.claim(NIGHTLY, TICKET);
    db.update(apikey).set(change).where(eq(apikey.id, NIGHTLY.keyId)).run();
    now += 60_000;
    expect(service.sweep()).toBe(1);
    expect(edges().at(-1)?.[3]).toBe('program-removed');
    // Its claim no longer stands in the way of the owner's other programs.
    expect(service.claim(BACKFILL, TICKET).ok).toBe(true);
  });
});
