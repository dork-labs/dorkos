/**
 * Checking a pending pairing, and finishing it: with the one-time code the space hands this
 * server, or with the code its approval page shows and the person types here.
 *
 * Which of the two it is follows the space. One whose features say `pairingCode: true` is asked
 * with `codeEntry: true` and waits for the typed code.
 *
 * @module services/communities/remote/pairing/pairing-code
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_API_V1_ROUTES,
  CommunityWireSpaceFeaturesResponseSchema,
  normalizePairingCode,
} from '@dorkos/shared/community-wire';
import {
  CommunityPairingExchangeSecretResponseSchema,
  CommunityPairingPollPrivateResponseSchema,
} from '@dorkos/shared/community-private-wire';
import { CONNECTION_SCOPES, type AdministerPairing } from '../administer/pairing-scopes.js';
import {
  RemoteConnectionAuthorizationError,
  type RemoteConnectionDescriptor,
  type RemoteConnectionStore,
} from '../connection-store.js';
import {
  communityApiPath,
  parseCommunityOrigin,
  pinnedJson,
  PinnedHttpError,
  PinnedOriginError,
} from '../pinned-origin.js';

/** Status returned to the browser without a one-time code or token. */
export interface RemotePairingPoll {
  /** The current non-secret descriptor when connected or still waiting. */
  connection: RemoteConnectionDescriptor | null;
  /** Exact stage of the local pairing. */
  status: 'pending' | 'code-required' | 'connected' | 'expired' | 'cancelled';
  /** With `code-required`: how many more times a code may be tried, when the space said. */
  codeTriesLeft?: number;
}

/** What the space made of a typed code. */
export interface RemotePairingCodeResult {
  /** The connection when it is connected or still waiting, and null once it is gone. */
  connection: RemoteConnectionDescriptor | null;
  /** How the try ended. */
  status: 'connected' | 'wrong-code' | 'too-many-tries' | 'expired' | 'cancelled';
  /** With `wrong-code`: how many more times a code may be tried, when the space said. */
  codeTriesLeft?: number;
}

/** A pairing still waiting at its space, with the proof this server holds for it. */
interface WaitingPairing {
  ref: CommunityRef;
  ownerKey: string;
  connection: RemoteConnectionDescriptor;
  origin: URL;
  communityId: string;
  pairingId: string;
  verifier: string;
}

/**
 * What a pairing start adds for a space that finishes with a typed code, and nothing for one
 * that does not offer it. A space from before the features read answers 404, which means none.
 * Any other failure is thrown, so a dropped request never reads as "not offered".
 *
 * @param origin - The space's pinned origin.
 * @param communityId - The space's id.
 */
export async function codeEntryFields(
  origin: URL,
  communityId: string
): Promise<{ codeEntry?: true }> {
  let answer: unknown;
  try {
    answer = await pinnedJson(
      origin,
      communityApiPath(communityId, COMMUNITY_API_V1_ROUTES.features)
    );
  } catch (error) {
    if (error instanceof PinnedHttpError && error.status === 404) return {};
    throw error;
  }
  const parsed = CommunityWireSpaceFeaturesResponseSchema.safeParse(answer);
  if (!parsed.success) throw new PinnedOriginError('REMOTE_RESPONSE');
  return parsed.data.features.pairingCode === true ? { codeEntry: true } : {};
}

/**
 * Ask the space once where a pairing stands, and finish it when the space hands over its
 * one-time code. Nothing secret is returned.
 *
 * @param store - The local connection store.
 * @param ref - The pending connection.
 * @param ownerKey - The local owner it belongs to.
 * @param administer - Keeps the manage credential a space may issue beside the grant.
 */
export async function checkPairing(
  store: RemoteConnectionStore,
  ref: CommunityRef,
  ownerKey: string,
  administer?: AdministerPairing
): Promise<RemotePairingPoll> {
  const waiting = await openPairing(store, ref, ownerKey);
  if ('status' in waiting) return waiting;
  const answer = await askSpace(waiting);
  if (answer.status === 'pending') return { status: 'pending', connection: waiting.connection };
  if (answer.status !== 'approved') {
    await store.disconnect(ref, ownerKey);
    return { status: endedAs(answer.status), connection: null };
  }
  if (answer.codeRequired)
    return {
      status: 'code-required',
      connection: waiting.connection,
      ...triesLeft(answer.codeTriesLeft),
    };
  if (!answer.code) {
    await store.disconnect(ref, ownerKey);
    throw new PinnedOriginError('REMOTE_RESPONSE');
  }
  return {
    status: 'connected',
    connection: await exchange(store, waiting, answer.code, administer),
  };
}

/**
 * Finish an approved pairing with the code the person typed.
 *
 * @param store - The local connection store.
 * @param ref - The pending connection.
 * @param ownerKey - The local owner it belongs to.
 * @param typed - The code as typed; spaces, dashes and letter case do not matter.
 * @param administer - Keeps the manage credential a space may issue beside the grant.
 */
export async function finishWithCode(
  store: RemoteConnectionStore,
  ref: CommunityRef,
  ownerKey: string,
  typed: string,
  administer?: AdministerPairing
): Promise<RemotePairingCodeResult> {
  const waiting = await openPairing(store, ref, ownerKey);
  if ('status' in waiting) return waiting;
  try {
    const connection = await exchange(store, waiting, normalizePairingCode(typed), administer);
    return { status: 'connected', connection };
  } catch (error) {
    const refusal = error instanceof PinnedHttpError ? error.remoteCode : undefined;
    const wrong = refusal === 'PAIRING_CODE_INVALID';
    if (!wrong && refusal !== 'STATE_CONFLICT') throw error;
    return afterRefusal(store, waiting, wrong, error);
  }
}

/** Ask the space what a refused code left behind, so the person is told how many tries remain. */
async function afterRefusal(
  store: RemoteConnectionStore,
  waiting: WaitingPairing,
  wrong: boolean,
  refusal: unknown
): Promise<RemotePairingCodeResult> {
  const stillWaiting = { status: 'wrong-code', connection: waiting.connection } as const;
  let answer: Awaited<ReturnType<typeof askSpace>>;
  try {
    answer = await askSpace(waiting);
  } catch (error) {
    // The code was refused either way; only the count is missing.
    if (wrong) return stillWaiting;
    throw error;
  }
  if (answer.status === 'pending' || answer.status === 'approved') {
    if (wrong) return { ...stillWaiting, ...triesLeft(answer.codeTriesLeft) };
    throw refusal;
  }
  await store.disconnect(waiting.ref, waiting.ownerKey);
  return {
    status: wrong && answer.status === 'cancelled' ? 'too-many-tries' : endedAs(answer.status),
    connection: null,
  };
}

/** Read a pairing this owner may finish, or say how it already ended. */
async function openPairing(
  store: RemoteConnectionStore,
  ref: CommunityRef,
  ownerKey: string
): Promise<
  | WaitingPairing
  | { status: 'connected'; connection: RemoteConnectionDescriptor }
  | { status: 'expired'; connection: null }
> {
  const record = await store.get(ref, ownerKey);
  if (record.status === 'connected')
    return { status: 'connected', connection: store.project(record) };
  if (record.status === 'reconnect-required') throw new RemoteConnectionAuthorizationError();
  if (!record.pairingId || !record.expiresAt) throw new PinnedOriginError('REMOTE_RESPONSE');
  if (Date.parse(record.expiresAt) <= Date.now()) {
    await store.disconnect(ref, ownerKey);
    return { status: 'expired', connection: null };
  }
  return {
    ref,
    ownerKey,
    connection: store.project(record),
    origin: parseCommunityOrigin(record.pinnedOrigin),
    communityId: record.remoteCommunityId,
    pairingId: record.pairingId,
    verifier: await store.verifier(ref, ownerKey),
  };
}

async function askSpace({ origin, communityId, pairingId, verifier }: WaitingPairing) {
  return CommunityPairingPollPrivateResponseSchema.parse(
    await pinnedJson(origin, communityApiPath(communityId, COMMUNITY_API_V1_ROUTES.pairingPoll), {
      pairingId,
      verifier,
    })
  );
}

/** Trade a code for this installation's credential, kept only in the encrypted store. */
async function exchange(
  store: RemoteConnectionStore,
  { ref, ownerKey, origin, communityId, pairingId, verifier }: WaitingPairing,
  code: string,
  administer: AdministerPairing | undefined
): Promise<RemoteConnectionDescriptor> {
  const parsed = CommunityPairingExchangeSecretResponseSchema.safeParse(
    await pinnedJson(
      origin,
      communityApiPath(communityId, COMMUNITY_API_V1_ROUTES.pairingExchange),
      { pairingId, code, verifier }
    )
  );
  if (!parsed.success) throw new PinnedOriginError('REMOTE_RESPONSE');
  const { grant, token, administerToken } = parsed.data;
  if (!CONNECTION_SCOPES.every((scope) => grant.scopes.includes(scope)))
    throw new PinnedOriginError('REMOTE_RESPONSE');
  const completed = await store.complete(ref, ownerKey, grant.memberId, token, {
    state: 'verified',
    effective: grant.capabilities,
    lastKnown: {
      lifecycle: grant.lifecycle,
      capabilities: grant.capabilities,
      verifiedAt: new Date().toISOString(),
    },
  });
  if (administerToken) await administer?.keep(ref, ownerKey, administerToken);
  return completed;
}

function endedAs(status: 'expired' | 'cancelled' | 'redeemed'): 'expired' | 'cancelled' {
  return status === 'cancelled' ? 'cancelled' : 'expired';
}

function triesLeft(count: number | undefined): { codeTriesLeft?: number } {
  return count === undefined ? {} : { codeTriesLeft: count };
}
