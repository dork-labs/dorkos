/**
 * The audit row's member mark (spec `member-checks` §7.2; Security's conditions for G5):
 * an allowed call by a caller the member directory made no member of carries
 * `member: 'outside'`, and a member's carries nothing.
 *
 * 1. The mark is inside the hashed bytes: stripping it behind the log's back breaks the chain.
 * 2. Absent is byte-identical to before: no key, never null (with the committed chain in
 *    `audit-chain-fixture.test.ts`, which verifies unchanged).
 * 3. Closed: any other value is refused at write and flagged at verify.
 * 4. Set only from the directory's server-side answer, never from input or metadata.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, eq, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { Member } from '@dorkos/shared/permissions';
import { hashInput } from '../audit-append.js';
import { AuditLog, computeAuditHash, type AuditInput } from '../audit-log.js';
import { ActivityService } from '../../activity/activity-service.js';
import { wireAuditTrail } from '../wire-audit-trail.js';
import { resetAuditTrail } from '../audit-trail.js';
import { composeRegistry, defineCapability } from '../../../core/capabilities/index.js';
import { createCapabilityAttributionObserver } from '../../../core/agent-identity/capability-attribution.js';
import {
  setMemberDirectory,
  type MemberDirectory,
} from '../../../core/member-checks/member-directory.js';

const OWNER = { accountId: 'install:example', kind: 'person', name: 'Owner' } as const;
const line = (over: Partial<AuditInput> = {}): AuditInput => ({
  actor: OWNER,
  source: { surface: 'app' },
  action: 'capability.invoked',
  operation: 'execute',
  outcome: 'ok',
  summary: 'Ran a thing',
  ...over,
});

/** Take the triggers away, as somebody holding the database file could. */
function dropTriggers(db: Db): void {
  db.$client.exec(`
    DROP TRIGGER audit_events_append_only_update;
    DROP TRIGGER audit_events_append_only_delete;
    DROP TRIGGER audit_events_chain_link;
  `);
}

describe('the member mark in the chain', () => {
  let db: Db;
  let log: AuditLog;
  beforeEach(() => {
    db = createTestDb();
    log = new AuditLog(db);
  });

  it('1: is inside the hashed bytes, so stripping or changing it breaks the chain', () => {
    // Purpose: fails if an edit to the mark behind the log's back could go unseen.
    const marked = log.record(line({ member: 'outside' }))!;
    expect(marked.member).toBe('outside');
    expect(log.verify().ok).toBe(true);
    dropTriggers(db);
    db.$client.exec(`UPDATE audit_events SET member = NULL WHERE seq = ${marked.seq}`);
    expect(log.verify()).toMatchObject({
      ok: false,
      firstBreak: { seq: marked.seq, reason: 'its contents do not match its hash' },
    });
  });

  it('2: absent emits no key, so a row without it hashes as rows did before', () => {
    // Purpose: fails if a member's row (or an old one) gained a key, even a null one.
    const plain = log.record(line())!;
    expect('member' in plain).toBe(false);
    const row = db.select().from(auditEvents).where(eq(auditEvents.seq, plain.seq)).get()!;
    expect(row.member).toBeNull();
    const { hash, ...unhashed } = row;
    expect(Object.keys(hashInput(unhashed))).not.toContain('member');
    expect(computeAuditHash(unhashed)).toBe(hash);
  });

  it('3: is closed: another value is refused at write and flagged at verify', () => {
    // Purpose: fails if the mark could carry anything but outside, written or planted.
    expect(log.record(line({ member: 'inside' as 'outside' }))).toBeUndefined();
    expect(db.select().from(auditEvents).all()).toHaveLength(0);
    const kept = log.record(line({ member: 'outside' }))!;
    dropTriggers(db);
    // Planted with a matching hash, so only the closed check can see it.
    const row = db.select().from(auditEvents).where(eq(auditEvents.seq, kept.seq)).get()!;
    const planted = { ...row, member: 'admin' as 'outside' };
    const { hash: _old, ...unhashed } = planted;
    db.update(auditEvents)
      .set({ member: planted.member, hash: computeAuditHash(unhashed) })
      .where(eq(auditEvents.seq, kept.seq))
      .run();
    expect(log.verify()).toMatchObject({
      ok: false,
      firstBreak: { seq: kept.seq, reason: 'its member mark is not one the log writes' },
    });
  });
});

describe('4: the mark comes only from the member gate', () => {
  let db: Db;
  let activity: ActivityService;
  afterEach(() => {
    setMemberDirectory(undefined);
    resetAuditTrail();
  });

  /** A directory that answers one member, or none, for every caller. */
  const answering = (member: Member | null): MemberDirectory => ({
    memberOf: () => member ?? { notAMember: true },
    ownerAccountOf: () => null,
    hasOwnerAccount: () => true,
    loginOn: () => false,
    resolveMember: () => ({
      notAMember: true,
      refusal: 'UNIDENTIFIED_CALLER',
      reason: 'named-nobody',
    }),
  });

  function registry() {
    db = createTestDb();
    activity = new ActivityService(db);
    wireAuditTrail({ db, activity, installId: 'inst-1', readOwnerAccount: () => null });
    return composeRegistry(
      [
        {
          name: 'demo',
          capabilities: [
            defineCapability({
              id: 'demo.change',
              title: 'Change a thing',
              description: 'Changes something reversible.',
              tier: 'act',
              area: null,
              areaNote: 'a test',
              input: z.object({ member: z.string().optional() }).passthrough(),
              output: z.object({ ok: z.boolean() }),
              surfaces: {},
              invoke: async () => ({ ok: true }),
            }),
          ],
        },
      ],
      { logger: noopLogger },
      createCapabilityAttributionObserver(activity)
    );
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const marks = () =>
    db
      .select()
      .from(auditEvents)
      .all()
      .map((row) => [row.action, row.member]);

  it("a member's line carries no mark; an outside caller's always does", async () => {
    // Purpose: fails if a member were marked, or an outside caller's allowed call were not.
    const reg = registry();
    setMemberDirectory(answering({ kind: 'person', level: 'owner' }));
    await reg.invoke('demo.change', {});
    setMemberDirectory(answering(null));
    await reg.invoke('demo.change', {});
    await flush();
    expect(marks()).toEqual([
      ['capability.invoked', null],
      ['capability.invoked', 'outside'],
    ]);
  });

  it('an agent outside is marked through the feed, from the typed fact, not metadata', async () => {
    // Purpose: fails if the tee dropped the mark, or took one from an event's metadata.
    const reg = registry();
    setMemberDirectory(answering(null));
    const identity = { agentPath: '/agents/example', displayName: 'Example', createdAt: 'x' };
    await reg.invoke('demo.change', {}, { identity });
    await activity.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'config',
      eventType: 'config.changed',
      summary: 'Changed',
      metadata: { member: 'outside', auditMember: 'outside' },
    });
    await flush();
    expect(marks()).toEqual([
      ['capability.invoked', 'outside'],
      ['config.changed', null],
    ]);
  });

  it('a caller cannot set it through its input or its context', async () => {
    // Purpose: fails if anything but the gate's answer could write the mark.
    const reg = registry();
    setMemberDirectory(answering({ kind: 'person', level: 'owner' }));
    await reg.invoke('demo.change', { member: 'outside' }, {
      member: 'outside',
    } as Parameters<typeof reg.invoke>[2]);
    await flush();
    expect(marks()).toEqual([['capability.invoked', null]]);
  });
});
