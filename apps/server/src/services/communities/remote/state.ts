/**
 * One local protected connection store shared by the pairing routes and the
 * later remote adapter. Constructed lazily after DORK_HOME is resolved at boot.
 *
 * @module services/communities/remote/state
 */
import type { Db } from '@dorkos/db';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  CommunityDeliverySnapshotSchema,
  type CommunityDeliverySnapshot,
} from '@dorkos/shared/community-deliveries';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { logger, logError } from '../../../lib/logger.js';
import { RemoteConnectionStore } from './connection-store.js';
import { OfficialSpace } from '../official-space.js';
import { officialSpaceUrl, spacesEnabled } from '../spaces-config.js';
import { RemoteWakePolicy } from './wake/wake-policy.js';
import { RemoteAnswerIn } from './wake/answer-in.js';
import { AnswerInStore } from './wake/answer-in-store.js';
import { TeammateSpend, type TeammateSpendNotices } from './wake/teammate-spend.js';
import { DEFAULT_WAKE_AGENTS_FROM, OFFICIAL_WAKE_AGENTS_FROM } from './wake/wake-setting.js';
import { RemoteCommunityPairingService, type RemoteInstallationAgent } from './pairing-service.js';
import { RemoteDmCommunityAdapter } from './adapter/remote-dm-adapter.js';
import { CommunityAgentEnrollmentStore } from './agent-enrollment-store.js';
import { CommunityOutboxStore } from './community-outbox-store.js';
import { RemoteAdministerCredentials } from './administer/administer-credentials.js';
import { pairingScopes } from './administer/pairing-scopes.js';
import { EncryptedFileCredentialStore } from '../../core/credential-provider.js';
import type { CommunityOutboxProjection } from './community-outbox-projection.js';
import type {
  CommunityOutboxRetryInput,
  CommunityOutboxRetryResult,
} from './community-outbox-worker.js';

let store: RemoteConnectionStore | undefined;
let officialSpace: OfficialSpace | undefined;
let wakePolicy: RemoteWakePolicy | undefined;
let teammateSpend: TeammateSpend | undefined;
let pairing: RemoteCommunityPairingService | undefined;
let administer: RemoteAdministerCredentials | undefined;
let db: Db | undefined;
let enrollments: CommunityAgentEnrollmentStore | undefined;
let lifecycle: RemoteCommunityLifecycle | undefined;
let deliveryProjection: CommunityOutboxProjection | undefined;
let deliveryRetry:
  ((input: CommunityOutboxRetryInput) => Promise<CommunityOutboxRetryResult>) | undefined;
const deliveryListeners = new Set<(ownerAuthorId: string) => void>();
let localAgentResolver: RemoteCommunityLocalAgentResolver | undefined;
const adapters = new Map<string, RemoteDmCommunityAdapter>();

/** One trusted local Mesh agent resolved from the browser's manifest id. */
export interface RemoteCommunityLocalAgent {
  /** Opaque local room-author id minted for this live Mesh manifest. */
  authorId: string;
  /** Current Mesh-backed label used only when creating the remote membership. */
  displayName: string;
}

/** Resolve an opaque browser manifest id without accepting a caller-supplied path. */
export interface RemoteCommunityLocalAgentResolver {
  (localAgentId: string): RemoteCommunityLocalAgent | null;
}

/** The locally durable stop surface; it never requires the remote service to be reachable. */
export interface RemoteCommunityLifecycle {
  haltRoom(
    communityRef: CommunityRef,
    remoteRoomId: string,
    ownerAuthorId: string
  ): Promise<number>;
  haltAgent(
    communityRef: CommunityRef,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<number>;
  haltRoomAgent(
    communityRef: CommunityRef,
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<number>;
  leaveRoom(
    communityRef: CommunityRef,
    remoteRoomId: string,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<void>;
  revokeEnrollment(
    communityRef: CommunityRef,
    localAgentId: string,
    ownerAuthorId: string
  ): Promise<void>;
  /** Fence every local authority derived from a rejected owner connection grant. */
  revokeConnection(communityRef: CommunityRef, ownerAuthorId: string): Promise<void>;
  /** Reconcile private background streams after native enrollment or membership changes. */
  refreshSubscriptions(): void;
}

/** The encrypted credential and owner-scoped metadata store for remote communities. */
export function getRemoteConnectionStore(): RemoteConnectionStore {
  return (store ??= new RemoteConnectionStore(resolveDorkHome(), undefined, (place) =>
    getOfficialSpace().isOfficialConnection(place)
  ));
}

/**
 * Which space is official, and whether a space may be reached right now (spec
 * `official-community-space` D4, D5). Follows every committed connection change; load it with
 * `load()` before anything remote starts, since until then no space is official.
 */
export function getOfficialSpace(): OfficialSpace {
  if (officialSpace) return officialSpace;
  const created = new OfficialSpace(resolveDorkHome(), officialSpaceUrl, spacesEnabled);
  officialSpace = created;
  getRemoteConnectionStore().onChange((changes) => created.follow(changes));
  return created;
}

/**
 * Load which space is official (spec `official-community-space` D5), before any remote work and
 * before the server listens. Until it has loaded no space is, so with spaces off nothing remote
 * is reachable (fail closed). A failed read is logged, never thrown: boot goes on without it.
 */
export async function loadOfficialSpace(): Promise<void> {
  try {
    await getOfficialSpace().load(() => getRemoteConnectionStore().places());
  } catch (err) {
    logger.warn('[Communities] Could not read which space is official', logError(err));
  }
}

/**
 * Whether a committed connection change may reach the app's windows: every change with spaces
 * on, and only the official space's with them off.
 *
 * @param change - The connection's place.
 */
export function isConnectionVisible(change: {
  pinnedOrigin: string;
  remoteCommunityId: string;
}): boolean {
  return spacesEnabled() || getOfficialSpace().isOfficialConnection(change);
}

/**
 * Who in each space may wake this install's agents, over the same connection store (spec
 * `official-community-space` D9). The first call starts reading the setting; until that read
 * lands the gate wakes nobody, so boot asks for it before any stream can start.
 */
export function getRemoteWakePolicy(): RemoteWakePolicy {
  if (wakePolicy) return wakePolicy;
  const connections = getRemoteConnectionStore();
  // The channels where any person's post wakes agents (spec D11), read the same way.
  const answerIn = new RemoteAnswerIn(
    new AnswerInStore(resolveDorkHome(), connections),
    connections
  );
  wakePolicy = new RemoteWakePolicy(
    connections,
    undefined,
    (place) =>
      getOfficialSpace().isOfficialConnection(place)
        ? OFFICIAL_WAKE_AGENTS_FROM
        : DEFAULT_WAKE_AGENTS_FROM,
    answerIn,
    getTeammateSpend()
  );
  void wakePolicy.reload();
  // Connections made before this start; each later pairing saves its own.
  void wakePolicy.saveOfficialChoices();
  void answerIn.reload();
  return wakePolicy;
}

/** Who tells the owner about the teammate counter; set at startup by `wireTeammateSpend`. */
const teammateSpendNotices: Required<TeammateSpendNotices> = {
  reached: async () => {
    throw new Error('Nobody is wired to tell the owner yet');
  },
  // Kept until someone can tell: the counter reads its file before startup wires the notices.
  reset: () => {
    teammateSpendResetUntold = true;
  },
};
let teammateSpendResetUntold = false;

/**
 * Set who tells the owner a space reached its teammate limit, or that the limits were reset
 * (DOR-2956). A reset that happened before this is told now.
 *
 * @param notices - The notifiers.
 */
export function setTeammateSpendNotices(notices: Required<TeammateSpendNotices>): void {
  teammateSpendNotices.reached = notices.reached;
  teammateSpendNotices.reset = notices.reset;
  if (teammateSpendResetUntold) {
    teammateSpendResetUntold = false;
    notices.reset();
  }
}

/**
 * Each space's monthly limit on what teammates' turns may cost, and this month's spending
 * (DOR-2956), read from its file on the first call.
 */
export function getTeammateSpend(): TeammateSpend {
  if (teammateSpend) return teammateSpend;
  teammateSpend = new TeammateSpend(resolveDorkHome(), getRemoteConnectionStore(), {
    reached: (reached) => teammateSpendNotices.reached(reached),
    reset: () => teammateSpendNotices.reset(),
  });
  return teammateSpend;
}

/**
 * The manage credentials connections hold apart from their grants (DOR-3005). Built with the
 * pairing service, so it hears every connection removed from then on. For person-only routes
 * only: never hand it to an agent's path or tool.
 */
export function getRemoteAdministerCredentials(): RemoteAdministerCredentials {
  return (administer ??= new RemoteAdministerCredentials(
    getRemoteConnectionStore(),
    new EncryptedFileCredentialStore(resolveDorkHome())
  ));
}

/** The production pairing service over the same protected connection store. */
export function getRemotePairingService(): RemoteCommunityPairingService {
  // Built first, so it hears every connection removed from here on and drops its credential.
  const administerCredentials = getRemoteAdministerCredentials();
  return (pairing ??= new RemoteCommunityPairingService(
    getRemoteConnectionStore(),
    (communityRef, ownerKey) =>
      getRemoteCommunityLifecycle().revokeConnection(communityRef, ownerKey),
    () => getRemoteCommunityLifecycle().refreshSubscriptions(),
    {},
    // Counted just before a deleted or taken-down community's copy is purged (DOR-2575). No
    // database yet means no outbox yet, so nothing can be waiting.
    (communityRef, ownerKey) =>
      db ? new CommunityOutboxStore(db).undeliveredCount(communityRef, ownerKey) : 0,
    readRemoteInstallationAgents,
    (url, origin, communityId) => getOfficialSpace().noteDiscovery(url, origin, communityId),
    {
      scopes: (origin, communityId) => pairingScopes(origin, communityId),
      keep: (ref, owner, token) => administerCredentials.save(ref, owner, token),
    }
  ));
}

/**
 * The agents this installation added to one Community for one owner, which disconnecting removes
 * there when still active here (DOR-2603). Read from this installation's own enrollments only;
 * the Community lets this installation's grant remove only the agents it enrolled (DOR-2612).
 * Revoked ones are included, marked inactive, so a connection a rejected grant fenced can still
 * name them; they are never removed from here (see RemoteCommunityPairingService.disconnect). No
 * database yet means no enrollment yet. Each is named as this app knows it, so the person recognises it, or `null` when
 * this app no longer has the agent.
 *
 * @param communityRef - The local connection ref.
 * @param ownerKey - The local owner the connection belongs to.
 */
export function readRemoteInstallationAgents(
  communityRef: CommunityRef,
  ownerKey: string
): RemoteInstallationAgent[] {
  if (!db || !enrollments) return [];
  return enrollments.allForOwner(communityRef, ownerKey).map((enrollment) => ({
    localAgentId: enrollment.localAgentId,
    remoteMemberId: enrollment.remoteMemberId,
    active: enrollment.state === 'active',
    displayName: resolveRemoteCommunityLocalAgent(enrollment.localAgentId)?.displayName ?? null,
  }));
}

/** Bind the trusted Mesh manifest-to-author lookup used by native enrollment and lifecycle code. */
export function setRemoteCommunityLocalAgentResolver(
  resolver: RemoteCommunityLocalAgentResolver
): void {
  localAgentResolver = resolver;
}

/** Resolve a browser manifest id through trusted local Mesh state, never a client path or author id. */
export function resolveRemoteCommunityLocalAgent(
  localAgentId: string
): RemoteCommunityLocalAgent | null {
  return localAgentResolver?.(localAgentId) ?? null;
}

/** Bind the consolidated SQLite database before any remote lifecycle route starts. */
export function setRemoteCommunityDb(database: Db): void {
  db = database;
  enrollments = new CommunityAgentEnrollmentStore(database);
}

/** Use the enrollment store owned by the one production remote-delivery runtime. */
export function setRemoteCommunityEnrollmentStore(next: CommunityAgentEnrollmentStore): void {
  enrollments = next;
}

/** Read durable owner-scoped native agent enrollment state. */
export function getRemoteCommunityEnrollmentStore(): CommunityAgentEnrollmentStore {
  if (!enrollments || !db)
    throw new Error('Remote community enrollment store requires startup database wiring');
  return enrollments;
}

/** Bind the production mirror lifecycle after the room subsystem is constructed. */
export function setRemoteCommunityLifecycle(next: RemoteCommunityLifecycle): void {
  lifecycle = next;
}

/** Read the native stop lifecycle. Startup wiring is required before routes serve requests. */
export function getRemoteCommunityLifecycle(): RemoteCommunityLifecycle {
  if (!lifecycle) throw new Error('Remote community lifecycle requires startup wiring');
  return lifecycle;
}

/** Bind the one in-process retry gate owned by the native delivery worker. */
export function setRemoteCommunityDeliveryRetry(
  retry: (input: CommunityOutboxRetryInput) => Promise<CommunityOutboxRetryResult>
): void {
  deliveryRetry = retry;
}

/** Release one owner-qualified transient delivery backoff through the sole worker. */
export function retryRemoteCommunityDelivery(
  input: CommunityOutboxRetryInput
): Promise<CommunityOutboxRetryResult> {
  if (!deliveryRetry) throw new Error('Remote community delivery retry requires startup wiring');
  return deliveryRetry(input);
}

/** Bind the browser-safe outbox projection after the room subsystem exists. */
export function setRemoteCommunityDeliveryProjection(next: CommunityOutboxProjection): void {
  deliveryProjection = next;
}

/** Publish a replacement delivery snapshot only to subscribers for that owner. */
export function publishRemoteCommunityDeliveryChanges(ownerAuthorId: string): void {
  for (const listener of deliveryListeners) listener(ownerAuthorId);
}

/** Subscribe to owner-qualified outbox changes; callers must release the listener. */
export function onRemoteCommunityDeliveryChange(
  listener: (ownerAuthorId: string) => void
): () => void {
  deliveryListeners.add(listener);
  return () => deliveryListeners.delete(listener);
}

/** Map private outbox rows to one strict, qualified browser replacement snapshot. */
export function getRemoteCommunityDeliverySnapshot(
  communityRef: CommunityRef,
  remoteRoomId: string,
  ownerAuthorId: string
): CommunityDeliverySnapshot {
  if (!deliveryProjection)
    throw new Error('Remote community delivery projection requires startup wiring');
  const deliveries = deliveryProjection
    .list(ownerAuthorId)
    .filter((item) => item.communityRef === communityRef && item.remoteRoomId === remoteRoomId)
    .map((item) => ({
      idempotencyKey: item.idempotencyKey,
      author: item.author,
      text: item.text,
      parentEntryId: item.parentEntryId,
      attachments: item.attachments.map((attachment) => ({
        name: attachment.name,
        contentType: attachment.mimeType,
        byteSize: attachment.size,
      })),
      ...(item.state === 'pending'
        ? { state: 'pending' as const, failure: null, retryable: item.retryable }
        : {
            state: 'failed' as const,
            failure: item.failure === 'expired' ? ('expired' as const) : ('not-confirmed' as const),
          }),
    }));
  return CommunityDeliverySnapshotSchema.parse({
    community: communityRef,
    roomId: remoteRoomId,
    deliveries,
  });
}

/** Resolve only the durable owner-qualified origin marker for one confirmed remote entry. */
export function getRemoteCommunityOriginIdempotencyKey(
  communityRef: CommunityRef,
  remoteRoomId: string,
  ownerAuthorId: string,
  remoteEntryId: string
): string | null {
  if (!deliveryProjection)
    throw new Error('Remote community delivery projection requires startup wiring');
  return deliveryProjection.originForRemoteEntry(
    communityRef,
    remoteRoomId,
    ownerAuthorId,
    remoteEntryId
  );
}

/** Construct the one native adapter shape used by connection lifecycle and qualified routes. */
export function getRemoteCommunityAdapter(
  ref: CommunityRef,
  ownerAuthorId: string
): RemoteDmCommunityAdapter {
  const key = `${ref}:${ownerAuthorId}`;
  let adapter = adapters.get(key);
  if (!adapter) {
    adapter = new RemoteDmCommunityAdapter(
      ref,
      ownerAuthorId,
      getRemoteConnectionStore(),
      getRemoteCommunityEnrollmentStore(),
      (communityRef, ownerKey) =>
        getRemoteCommunityLifecycle().revokeConnection(communityRef, ownerKey),
      // A request answered `410 COMMUNITY_DELETED` or `423 COMMUNITY_TAKEN_DOWN`: check access
      // now, which records it and purges the copies (DOR-2334).
      (communityRef, ownerKey) => {
        void getRemotePairingService()
          .communityGoneSeen(communityRef, ownerKey)
          .catch(() => undefined);
      }
    );
    adapters.set(key, adapter);
  }
  return adapter;
}
