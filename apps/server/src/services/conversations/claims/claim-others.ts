/**
 * Who else holds a ticket or pull request, across claim spaces (DOR-5463).
 *
 * A claim is exclusive inside one claim space only: one agent's chats share
 * one (`work_claims`), one owner's programs share another
 * (`work_program_claims`). Nothing is refused across them, but each claim's
 * answer says who else holds the item, as the caller may see them, so a chat
 * and a program never take one job blind.
 *
 * What a caller sees of another holder is the private span and nothing more:
 * that a chat or a program holds it, and the day it began. Never a chat, a
 * title, a note, a program's name or its key id, and two holders that read the
 * same read as one, with no count (the work graph's private-row rule). A
 * program reads, to an agent, as "a program key".
 *
 * Only a ticket (`DOR-1234`) or a pull request written `PR #42` crosses from a
 * chat (`parseClaimKey`): any other chat key, `owner/repo#42` included, is a
 * free-text key, as private as the chat that wrote it, so it never matches. A
 * program's `owner/repo#42` claim crosses to other programs, never to a chat.
 * Reading a chat's `owner/repo#42` key as that pull request would change what
 * DOR-4972 records as an edge, so it is left to a change of its own.
 *
 * @module services/conversations/claims/claim-others
 */
import { and, eq, ne, workClaims, workProgramClaims, type Db } from '@dorkos/db';
import { formatEntityRef, type EntityRef } from '@dorkos/shared/entity-ref';
import type { WorkKind } from '@dorkos/shared/work-graph-reads';
import type { OtherClaimHolder } from '@dorkos/shared/program-schemas';
import { CLAIM_IDLE_LIMIT_MS } from './work-claim-service.js';

/** Whose claim space the caller is in: its own holders are not "others". */
export type ClaimSpace = { agentId: string } | { ownerAccountId: string };

/** What {@link otherLiveHolders} reads. */
export interface OtherHoldersSources {
  /** The DorkOS database. */
  db: Db;
  /** The clock, in epoch milliseconds. */
  now: number;
  /** The program ids among these whose keys still work. */
  liveKeys: (keyIds: readonly string[]) => ReadonlySet<string>;
}

/**
 * The live holders of `item` outside `space`, as private spans.
 *
 * @param sources - The database, the clock and the key check.
 * @param item - The ticket or pull request.
 * @param space - The caller's own claim space, left out.
 */
export function otherLiveHolders(
  sources: OtherHoldersSources,
  item: EntityRef<WorkKind>,
  space: ClaimSpace
): OtherClaimHolder[] {
  const { db, now } = sources;
  const ref = formatEntityRef({ kind: item.kind, id: item.id });
  const live = (lastSeenAt: string) => now - Date.parse(lastSeenAt) <= CLAIM_IDLE_LIMIT_MS;
  const found: OtherClaimHolder[] = [];

  const chats = db
    .select({ claimedAt: workClaims.claimedAt, lastSeenAt: workClaims.lastSeenAt })
    .from(workClaims)
    .where(
      'agentId' in space
        ? and(eq(workClaims.claimKey, ref), ne(workClaims.agentId, space.agentId))
        : eq(workClaims.claimKey, ref)
    )
    .all();
  for (const row of chats) {
    if (live(row.lastSeenAt))
      found.push({ holder: 'chat', startDay: row.claimedAt.slice(0, 10), label: 'a chat' });
  }

  const programs = db
    .select({
      keyId: workProgramClaims.keyId,
      claimedAt: workProgramClaims.claimedAt,
      lastSeenAt: workProgramClaims.lastSeenAt,
    })
    .from(workProgramClaims)
    .where(
      'ownerAccountId' in space
        ? and(
            eq(workProgramClaims.itemRef, ref),
            ne(workProgramClaims.ownerAccountId, space.ownerAccountId)
          )
        : eq(workProgramClaims.itemRef, ref)
    )
    .all()
    .filter((row) => live(row.lastSeenAt));
  const working = sources.liveKeys(programs.map((row) => row.keyId));
  for (const row of programs) {
    if (working.has(row.keyId))
      found.push({
        holder: 'program',
        startDay: row.claimedAt.slice(0, 10),
        label: 'a program key',
      });
  }

  const seen = new Set<string>();
  return found
    .filter((other) => {
      const key = `${other.holder}|${other.startDay}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) =>
      a.startDay === b.startDay
        ? a.holder.localeCompare(b.holder)
        : a.startDay.localeCompare(b.startDay)
    );
}
