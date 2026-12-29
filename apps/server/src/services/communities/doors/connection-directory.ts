/**
 * The connections a listing shows: each one with what waits in it and the owner's notice, and what
 * leaving one forgets. The list, one connection's status and disconnecting share one set of
 * caches, so what one of them forgets no other can still show.
 *
 * @module services/communities/doors/connection-directory
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  CommunityConnectionDescriptorSchema,
  type CommunityConnectionDescriptor,
} from '@dorkos/shared/community-connections';

import type { CommunityOwnerNoticeAnnouncer } from '../../notifications/emitters/community-owner-replacement.js';
import type { CommunityAttentionCache } from '../remote/community-attention-cache.js';
import type { CommunityOwnerNoticeCache } from '../remote/community-owner-notice-cache.js';
import type { RemoteCommunityPairingService } from '../remote/pairing-service.js';
import type { RemoteCommunityAdapter } from '../remote/remote-community-adapter.js';

/** The two reads a listing makes of each space, by connection and owner. */
type SpaceActivityReads = (
  ref: CommunityRef,
  owner: string
) => Pick<RemoteCommunityAdapter, 'attention' | 'ownerReplacementNotice'>;

/**
 * What this connection's access allows for counts: `read` fetches them now,
 * `offline` keeps showing the last confirmed ones (the Community did not
 * answer this read, but could read before), and `none` means counts must go.
 */
function attentionAccess(connection: CommunityConnectionDescriptor): 'read' | 'offline' | 'none' {
  if (connection.status !== 'connected' || !connection.access) return 'none';
  const { state, effective, lastKnown } = connection.access;
  if (state === 'verified') return effective.read ? 'read' : 'none';
  if (state === 'unverified') return lastKnown?.capabilities.read ? 'offline' : 'none';
  return 'none';
}

/**
 * The per-connection reads a connection listing adds, each held within the same budget, and the
 * announcer that tells the owner once about each notice those reads find.
 */
interface ActivityCaches {
  attention: CommunityAttentionCache;
  ownerNotice: CommunityOwnerNoticeCache;
  announcer: CommunityOwnerNoticeAnnouncer;
}

/**
 * Add attention, and the owner's notice about a request to replace them, only after the local
 * owner and remote read grant are verified.
 *
 * Remote answers are untrusted. Any failure — transport, a slow answer, or
 * counts that break a descriptor rule — leaves this one connection on the last
 * counts its Community confirmed (`stale`) or on `unavailable`, so a single
 * broken or slow Community can never fail or stall the whole list and hide the
 * Remove control the owner needs to drop it. A Community that is offline this
 * read is not asked at all and keeps its last confirmed counts, also `stale`.
 *
 * The owner notice is asked at the same moment as the counts, so it adds nothing to how long the
 * list takes. Unlike the counts it is never kept past about a minute: an offline Community, or
 * one that stays slow or fails, shows none rather than an old one (DOR-2543). Each notice shown
 * is handed to the announcer, which raises its notification once, ever; the list never waits
 * for that.
 */
async function withAttention(
  connection: CommunityConnectionDescriptor,
  owner: string,
  caches: ActivityCaches,
  spaceOf: SpaceActivityReads
): Promise<CommunityConnectionDescriptor> {
  const access = attentionAccess(connection);
  if (access === 'none') {
    caches.attention.forget(owner, connection.ref);
    caches.ownerNotice.forget(owner, connection.ref);
    return connection;
  }
  const [attention, ownerNotice] =
    access === 'offline'
      ? [caches.attention.lastConfirmed(owner, connection.ref), undefined]
      : await Promise.all([
          caches.attention.read(owner, connection.ref, () =>
            spaceOf(connection.ref, owner).attention()
          ),
          caches.ownerNotice.read(owner, connection.ref, () =>
            spaceOf(connection.ref, owner).ownerReplacementNotice()
          ),
        ]);
  const enriched = CommunityConnectionDescriptorSchema.safeParse({
    ...connection,
    attention,
    ...(ownerNotice ? { ownerNotice } : {}),
  });
  // Counts that break a descriptor rule must not take a valid notice down with them.
  const result = enriched.success
    ? enriched.data
    : (CommunityConnectionDescriptorSchema.safeParse({
        ...connection,
        ...(ownerNotice ? { ownerNotice } : {}),
      }).data ?? connection);
  if (result.ownerNotice)
    void caches.announcer.announce(result.ref, result.label, result.ownerNotice);
  return result;
}

/** What the connection directory works with. */
export interface ConnectionDirectoryDeps extends ActivityCaches {
  /** The stored connections. */
  connections: Pick<RemoteCommunityPairingService, 'list' | 'status' | 'disconnect'>;
  /** One space's reads. */
  spaceOf: SpaceActivityReads;
  /** Forget what the Settings tab kept about one space. */
  forgetSettings: (owner: string, ref: CommunityRef) => Promise<void>;
}

/** This DorkOS's space connections, as its owner sees them. */
export class ConnectionDirectory {
  readonly #deps: ConnectionDirectoryDeps;

  constructor(deps: ConnectionDirectoryDeps) {
    this.#deps = deps;
  }

  /**
   * The owner's connections, each with its counts and notice.
   *
   * @param owner - The owner's local author id.
   * @param officialOnly - Show the official space alone, as while spaces are off
   *   (spec `official-community-space` D5).
   */
  async list(owner: string, officialOnly: boolean): Promise<CommunityConnectionDescriptor[]> {
    const { connections, attention, ownerNotice, spaceOf } = this.#deps;
    const listed = await connections.list(owner);
    const shown = officialOnly ? listed.filter((item) => item.official === true) : listed;
    const readable = shown
      .filter((item) => attentionAccess(item) !== 'none')
      .map((item) => item.ref);
    attention.retainOnly(owner, readable);
    ownerNotice.retainOnly(owner, readable);
    return Promise.all(shown.map((item) => withAttention(item, owner, this.#deps, spaceOf)));
  }

  /**
   * One connection, with its counts and notice.
   *
   * @param ref - The connection.
   * @param owner - The owner's local author id.
   */
  async status(ref: CommunityRef, owner: string): Promise<CommunityConnectionDescriptor> {
    const { connections, attention, ownerNotice, spaceOf } = this.#deps;
    attention.retainOwner(owner);
    ownerNotice.retainOwner(owner);
    return withAttention(await connections.status(ref, owner), owner, this.#deps, spaceOf);
  }

  /**
   * Leave a space. Even a failed disconnect may have removed the local copy, so its counts and
   * notices are forgotten either way.
   *
   * @param ref - The connection.
   * @param owner - The owner's local author id.
   */
  async disconnect(
    ref: CommunityRef,
    owner: string
  ): Promise<Awaited<ReturnType<RemoteCommunityPairingService['disconnect']>>> {
    const { connections, attention, ownerNotice, forgetSettings } = this.#deps;
    try {
      return await connections.disconnect(ref, owner);
    } finally {
      attention.forget(owner, ref);
      ownerNotice.forget(owner, ref);
      await forgetSettings(owner, ref).catch(() => undefined);
    }
  }
}
