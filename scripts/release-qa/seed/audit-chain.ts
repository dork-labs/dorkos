/**
 * The seed's audit log (DOR-5740): a valid hash chain at real scale with exactly one broken link,
 * planted on purpose. Real homes have hit a broken chain; the upgrade rows check that the old build
 * and the candidate both report the break at exactly that row, and that the rest verifies.
 *
 * @module scripts/release-qa/seed/audit-chain
 */
import type Database from 'better-sqlite3';
import {
  computeAuditHash,
  GENESIS_HASH,
} from '../../../apps/server/src/services/record/audit/audit-append.js';
import { DAY, letters, NOW, pick, rand, ulid, WINDOW_DAYS, words } from './values.js';

/** What the chain holds, for the manifest: the rows written and where the break is. */
export interface AuditPlan {
  rows: number;
  brokenSeq: number | null;
  brokenHash: string | null;
}

/**
 * Append `target` rows to `audit_events`, linking each to the last, with one stored hash that is
 * not its row's about 60% of the way in.
 *
 * @param db - The open database, holding the OLD build's schema.
 * @param target - How many rows to write.
 * @param have - The columns the old build's `audit_events` has; only those are written or hashed.
 * @param batch - Rows per transaction.
 */
export function seedAuditChain(
  db: Database.Database,
  target: number,
  have: Set<string>,
  batch: number
): AuditPlan {
  const audit: AuditPlan = { rows: 0, brokenSeq: null, brokenHash: null };
  const last = db.prepare('select seq, hash from audit_events order by seq desc limit 1').get() as
    { seq: number; hash: string } | undefined;
  let seq = last?.seq ?? 0;
  let prev = last?.hash ?? GENESIS_HASH;
  const brokenAt = seq + Math.max(1, Math.floor(target * 0.6));
  const ACTIONS = [
    'config.changed',
    'agent.created',
    'session.started',
    'tool.executed',
    'connection.used',
    'room.posted',
    'todo.added',
  ];
  const OPS = ['create', 'modify', 'remove', 'access', 'execute'] as const;
  const actors = Array.from({ length: 40 }, () => ({
    id: ulid(),
    name: `qa-${letters(6)}`,
    kind: pick(['person', 'agent', 'system'] as const),
  }));
  const sessions = Array.from({ length: 2000 }, () => ulid());
  const sqlCols = [
    'seq',
    'id',
    'at',
    'space_id',
    'actor_id',
    'actor_kind',
    'actor_name',
    'actor_program_id',
    'on_behalf_of',
    'credential',
    'source',
    'session_id',
    'action',
    'operation',
    'target_type',
    'target_id',
    'target_name',
    'container_id',
    'outcome',
    'error',
    'change',
    'reason',
    'links',
    'summary',
    'visibility',
    'participants',
    'member',
    'approver',
    'prev_hash',
    'hash',
  ].filter((c) => have.has(c));
  const ins = db.prepare(
    `insert into audit_events (${sqlCols.join(', ')}) values (${sqlCols.map(() => '?').join(', ')})`
  );
  let at = NOW - WINDOW_DAYS * DAY;
  const step = (WINDOW_DAYS * DAY) / target;
  for (let done = 0; done < target;) {
    const n = Math.min(batch, target - done);
    db.transaction(() => {
      for (let i = 0; i < n; i++) {
        seq++;
        at += step;
        const actor = pick(actors);
        const session = rand() < 0.7 ? pick(sessions) : null;
        const row = {
          seq,
          id: ulid(),
          at: new Date(Math.floor(at)).toISOString(),
          spaceId: null,
          actorId: actor.id,
          actorKind: actor.kind,
          actorName: actor.name,
          actorProgramId: null,
          onBehalfOf: null,
          credential: null,
          source: JSON.stringify(
            session ? { sessionId: session, surface: 'qa' } : { surface: 'qa' }
          ),
          sessionId: session,
          action: pick(ACTIONS),
          operation: pick(OPS),
          targetType: 'qa',
          targetId: ulid(),
          targetName: `qa-${letters(5)}`,
          containerId: null,
          outcome: rand() < 0.95 ? 'ok' : pick(['failed', 'refused'] as const),
          error: null,
          change: null,
          reason: null,
          links: null,
          summary: `qa- ${words(3, 10)}`,
          visibility: 'space' as const,
          participants: null,
          member: null,
          approver: null,
          prevHash: prev,
        };
        // The optional columns are NULL, which adds nothing to a hash, so every build hashes this row the same.
        let hash = computeAuditHash(row as Parameters<typeof computeAuditHash>[0]);
        if (seq === brokenAt) {
          // The planted break: a stored hash that is not this row's. The next row links to it, as an
          // edit made with sqlite3 and the file would leave it, so the insert trigger still allows it.
          hash = Array.from({ length: 64 }, () => pick([...'0123456789abcdef'])).join('');
          audit.brokenSeq = seq;
          audit.brokenHash = hash;
        }
        const bySql: Record<string, unknown> = {
          seq,
          id: row.id,
          at: row.at,
          space_id: null,
          actor_id: row.actorId,
          actor_kind: row.actorKind,
          actor_name: row.actorName,
          actor_program_id: null,
          on_behalf_of: null,
          credential: null,
          source: row.source,
          session_id: row.sessionId,
          action: row.action,
          operation: row.operation,
          target_type: row.targetType,
          target_id: row.targetId,
          target_name: row.targetName,
          container_id: null,
          outcome: row.outcome,
          error: null,
          change: null,
          reason: null,
          links: null,
          summary: row.summary,
          visibility: row.visibility,
          participants: null,
          member: null,
          approver: null,
          prev_hash: prev,
          hash,
        };
        ins.run(...sqlCols.map((c) => bySql[c]));
        prev = hash;
      }
    })();
    done += n;
  }
  audit.rows = target;
  return audit;
}
