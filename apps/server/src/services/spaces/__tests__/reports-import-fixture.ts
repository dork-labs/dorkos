/**
 * The reports the import suite carries through an export and back: two of messages (0034) and two
 * of people (0050), one open and one resolved of each.
 */
import type { Pool } from 'pg';
import { expect } from 'vitest';

/** The source ids of the seeded reports, and of what they are about. */
export interface SeededReports {
  ownerId: string;
  memberId: string;
  root: string;
  reply: string;
  messages: { open: string; resolved: string };
  people: { open: string; resolved: string };
}

/**
 * Seed the four reports: the member's open ones are about the owner's message and the owner, and
 * the owner's resolved ones are about a reply and the member.
 *
 * @param pool - The test database.
 * @param source - The space to export, and its owner.
 * @param memberId - The other member.
 * @param messages - The messages reported.
 * @returns The ids to look for after the import.
 */
export async function seedReports(
  pool: Pool,
  source: { communityId: string; owner: { memberId: string } },
  memberId: string,
  messages: { root: string; reply: string }
): Promise<SeededReports> {
  const ownerId = source.owner.memberId;
  const add = async (
    table: 'reports' | 'member_reports',
    subject: string,
    by: string,
    row: { reason: string; note: string; resolved: boolean }
  ) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO ${table}(community_id,${table === 'reports' ? 'entry_id' : 'subject_member_id'},
           reporter_member_id,reason,note,status,action,resolver_member_id,resolved_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $8::uuid IS NULL THEN NULL ELSE now() END)
         RETURNING id`,
        [
          source.communityId,
          subject,
          by,
          row.reason,
          row.note,
          row.resolved ? 'actioned' : 'open',
          row.resolved ? 'mute' : null,
          row.resolved ? ownerId : null,
        ]
      )
    ).rows[0].id;
  const resolved = { reason: 'harassment', note: 'Rude', resolved: true };
  return {
    ownerId,
    memberId,
    root: messages.root,
    reply: messages.reply,
    messages: {
      open: await add('reports', messages.root, memberId, {
        reason: 'spam',
        note: 'Loud',
        resolved: false,
      }),
      resolved: await add('reports', messages.reply, ownerId, resolved),
    },
    people: {
      open: await add('member_reports', ownerId, memberId, {
        reason: 'other',
        note: 'Odd name',
        resolved: false,
      }),
      resolved: await add('member_reports', memberId, ownerId, resolved),
    },
  };
}

/**
 * Check the imported space holds exactly the seeded reports, keyed to its own ids.
 *
 * @param pool - The test database.
 * @param communityId - The imported space.
 * @param derive - A source id's id in the imported space.
 * @param seeded - What {@link seedReports} returned.
 */
export async function expectImportedReports(
  pool: Pool,
  communityId: string,
  derive: (id: string) => string,
  seeded: SeededReports
): Promise<void> {
  const read = async (table: 'reports' | 'member_reports') =>
    (
      await pool.query(
        `SELECT id,${table === 'reports' ? 'entry_id' : 'subject_member_id'} AS subject,
           reporter_member_id,reason,note,status,action,resolver_member_id,origin
         FROM ${table} WHERE community_id=$1 ORDER BY status DESC`,
        [communityId]
      )
    ).rows;
  // About the owner, who made the export: it leaves out who reported them, and their note.
  const open = {
    reporter_member_id: null,
    note: null,
    status: 'open',
    action: null,
    resolver_member_id: null,
    origin: 'imported',
  };
  const resolved = {
    reporter_member_id: derive(seeded.ownerId),
    reason: 'harassment',
    note: 'Rude',
    status: 'actioned',
    action: 'mute',
    resolver_member_id: derive(seeded.ownerId),
    origin: 'imported',
  };
  expect(await read('reports')).toEqual([
    {
      ...open,
      id: derive(seeded.messages.open),
      subject: derive(seeded.root),
      reason: 'spam',
    },
    { ...resolved, id: derive(seeded.messages.resolved), subject: derive(seeded.reply) },
  ]);
  expect(await read('member_reports')).toEqual([
    {
      ...open,
      id: derive(seeded.people.open),
      subject: derive(seeded.ownerId),
      reason: 'other',
    },
    { ...resolved, id: derive(seeded.people.resolved), subject: derive(seeded.memberId) },
  ]);
}
