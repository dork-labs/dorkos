/**
 * One author as plain facts for the room viewer makers (spec `member-checks` §8.4; t1m,
 * Q5): the rooms read their own key format here, with the author registry's own two
 * spellings of a human's key, so no key format crosses into the member checks. The makers
 * decide who is the Owner member from these facts; this file decides nothing.
 *
 * @module services/rooms/service/room-author-facts
 */
import type { RoomAuthorFacts } from '../../core/member-checks/member-gate.js';
import {
  accountNaturalKey,
  LOCAL_HUMAN_NATURAL_KEY,
  type AuthorRecord,
  type AuthorRegistry,
} from '../author-registry.js';

/**
 * An author row as the facts a viewer maker takes: its kind, and for a human the account
 * its key is bound to, or `null` for the local person. A human key that is neither (a
 * person on another platform) reads as `external`.
 *
 * @param author - The author row.
 */
export function roomAuthorFacts(
  author: Pick<AuthorRecord, 'id' | 'kind' | 'naturalKey'>
): RoomAuthorFacts {
  const { id: authorId, kind, naturalKey } = author;
  if (kind !== 'human') return { authorId, kind, account: null };
  if (naturalKey === LOCAL_HUMAN_NATURAL_KEY) return { authorId, kind, account: null };
  const account = naturalKey.slice(naturalKey.indexOf(':') + 1);
  return accountNaturalKey(account) === naturalKey
    ? { authorId, kind, account }
    : { authorId, kind: 'external', account: null };
}

/** The space a maker takes for server work in the rooms: see `room-work-space.ts`. */
export { roomWorkSpace } from './room-work-space.js';

/**
 * The facts for an author id, read from the registry. An id the registry does not hold reads
 * as the system's, which no maker makes a member.
 *
 * @param registry - The rooms' author registry.
 * @param authorId - The author.
 */
export function roomAuthorFactsById(
  registry: Pick<AuthorRegistry, 'getById'>,
  authorId: string
): RoomAuthorFacts {
  const author = registry.getById(authorId);
  return author ? roomAuthorFacts(author) : { authorId, kind: 'system', account: null };
}
