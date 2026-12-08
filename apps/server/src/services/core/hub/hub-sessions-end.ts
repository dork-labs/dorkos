/**
 * A hub signs everyone out when DorkOS Cloud asks (`@dork-labs/cloud-api`
 * `hub-sessions-end.ts`). The ask rides the assignment: a counter,
 * `sessionsEndEpoch`, that only rises, and the time the exposure may have
 * started, `sessionsEndExposureSince`. When the counter is above the one this
 * hub applied, `syncHubAssignment` runs {@link applyHubSessionsEnd} before it
 * offers the assignment, serves or confirms.
 *
 * What it ends, in this order:
 *
 * 1. **Every outstanding link code** (`hub-relay/link-codes.ts`).
 * 2. **Every linked computer's relay secret** (`hub-relay/computer-store.ts`).
 *    A computer linked at or after the exposure began is forgotten, and its
 *    owner links it again; every other one re-keys with its pinned key
 *    (`hub-relay/computer-rekey.ts`). Live connections close.
 * 3. Then one database transaction: **every sign-in session** (browser and
 *    phone alike: both are rows of `session`), **every API key** at the
 *    `apikey` table (the seeded legacy MCP key too, which the programs list
 *    never touches), **one audit row** (who asked, the counter, the
 *    assignment it came with, and counts only), and **the applied counter**.
 *    The counter and the deletion share one transaction in one store, so a
 *    counter that reads "applied" always means those sessions are gone.
 *
 * Steps 1 and 2 are safe to run twice, so a failure anywhere leaves the
 * counter unapplied and the next read runs it all again. After the commit,
 * each ended session's live streams close, the cookie cache stops vouching for
 * any of them, and browser device ids minted before it stop naming a device
 * (`hub-relay/browser-device.ts`).
 *
 * The steps that reach the relay, the link codes and the audit trail are
 * wired in at startup (`startup/hub/hub-sessions-end.ts`); the database steps are
 * here ({@link databaseSessionsEndSteps}).
 *
 * The confirmation then lists the secrets the owner saved since the exposure
 * began, by kind and provider only, so the owner can be told what to rotate.
 * Nothing here revokes those: the hub cannot rotate a key at a provider.
 *
 * @module services/core/hub/hub-sessions-end
 */
import type { HubSecretSettingWritten } from '@dork-labs/cloud-api';
import { apikey, eq, hubSessionsEnd, session, type Db, type DbTransaction } from '@dorkos/db';

import { logger } from '../../../lib/logger.js';

/** The one row's key in `hub_sessions_end`. */
const ROW_ID = 'hub';

/** The counter this hub last applied, and the exposure it applied it for. */
export interface AppliedHubSessionsEnd {
  /** The counter; 0 when the hub never signed everyone out. */
  epoch: number;
  /** When the exposure may have started, or `null` when the service gave no time. */
  exposureSince: string | null;
  /**
   * The secrets saved since then, listed once when it was applied and sent
   * with every confirmation after: never worked out again, so nothing that
   * breaks later can keep a hub that already signed everyone out from serving.
   */
  secretsListed: HubSecretSettingWritten[];
}

/** What the service asked, read from an assigned assignment. */
export interface HubSessionsEndRequest {
  /** The raised counter. */
  epoch: number;
  /** When the exposure may have started, or `null` for "any time". */
  exposureSince: string | null;
  /** The assignment it came with, recorded as the service's reference. */
  assignmentId: string;
}

/** How many of each credential one sign-out ended. */
export interface HubSessionsEndCounts {
  sessions: number;
  apiKeys: number;
  computersToRekey: number;
  computersDropped: number;
  linkCodes: number;
}

/** What ending the relay secrets did: which computers must re-key, which were forgotten. */
export interface EndedComputers {
  rekeyNeeded: string[];
  dropped: string[];
}

/**
 * Each step, so a test can make any one of them fail. The live steps are
 * wired at startup (`startup/hub/hub-sessions-end.ts`).
 */
export interface HubSessionsEndSteps {
  /** The secrets saved since `since` (every one held when `null`), by kind and provider. */
  listSecrets: (since: string | null) => Promise<HubSecretSettingWritten[]>;
  /** Clear credentials kept outside the database that the hub can revoke itself. */
  clearKeptCredentials: () => void;
  /** Stop every relay secret working; forget computers linked since `since`. */
  endRelaySecrets: (since: Date | null) => Promise<EndedComputers>;
  /** Close a computer's live connection; `forgotten` when it was dropped, not kept. */
  closeComputer: (computerId: string, forgotten: boolean) => void;
  /** Void every outstanding link code; how many. */
  voidLinkCodes: () => number;
  /** Delete every sign-in session; the ids deleted. */
  endSignIns: (tx: DbTransaction) => string[];
  /** Delete every API key; how many. */
  revokeApiKeys: (tx: DbTransaction) => number;
  /** Write the audit row. */
  recordAudit: (
    tx: DbTransaction,
    request: HubSessionsEndRequest,
    counts: HubSessionsEndCounts
  ) => void;
  /** Store the applied counter and the secrets listed. */
  storeEpoch: (
    tx: DbTransaction,
    request: HubSessionsEndRequest,
    appliedAt: string,
    secretsListed: HubSecretSettingWritten[]
  ) => void;
  /**
   * After the commit, what lives only in memory: each ended session's live
   * streams close, the cookie cache stops vouching for any of them, and what
   * reads the counter from memory (browser device ids) takes the new one. A
   * restart redoes it: the gate distrusts the cookie cache after a restart,
   * and device ids are read against the stored counter on every sync. A
   * failure here is logged, never thrown: the counter is already stored.
   */
  committed: (endedSessionIds: string[], epoch: number) => void;
}

/**
 * The counter this hub applied, or epoch 0 when it never signed everyone out.
 *
 * @param db - The server's database.
 */
export function readAppliedHubSessionsEnd(db: Db): AppliedHubSessionsEnd {
  const row = db.select().from(hubSessionsEnd).where(eq(hubSessionsEnd.id, ROW_ID)).get();
  if (!row) return { epoch: 0, exposureSince: null, secretsListed: [] };
  let secretsListed: HubSecretSettingWritten[] = [];
  try {
    secretsListed = JSON.parse(row.secretsListed) as HubSecretSettingWritten[];
  } catch {
    logger.error('[Hub] The secrets listed at the last sign-out could not be read');
  }
  return { epoch: row.appliedEpoch, exposureSince: row.exposureSince, secretsListed };
}

/** The steps that only touch the database: sessions, API keys and the counter. */
export const databaseSessionsEndSteps: Pick<
  HubSessionsEndSteps,
  'endSignIns' | 'revokeApiKeys' | 'storeEpoch'
> = {
  endSignIns: (tx) => {
    const rows = tx.select({ id: session.id }).from(session).all();
    tx.delete(session).run();
    return rows.map((row) => row.id);
  },
  revokeApiKeys: (tx) => tx.delete(apikey).run().changes,
  storeEpoch: (tx, request, appliedAt, secretsListed) => {
    const values = {
      appliedEpoch: request.epoch,
      appliedAt,
      exposureSince: request.exposureSince,
      secretsListed: JSON.stringify(secretsListed),
    };
    tx.insert(hubSessionsEnd)
      .values({ id: ROW_ID, ...values })
      .onConflictDoUpdate({ target: hubSessionsEnd.id, set: values })
      .run();
  },
};

/**
 * Sign everyone out, as the module doc says. Throws on any failure, with the
 * counter left unapplied; the caller refuses to serve and asks again.
 *
 * @param db - The server's database: sessions, API keys, audit and counter.
 * @param request - What the service asked.
 * @param steps - The steps (`startup/hub/hub-sessions-end.ts` wires the live ones).
 * @param now - The clock, for tests.
 * @returns How many of each credential it ended, and the secrets it listed.
 */
export async function applyHubSessionsEnd(
  db: Db,
  request: HubSessionsEndRequest,
  steps: HubSessionsEndSteps,
  now: () => Date = () => new Date()
): Promise<{ counts: HubSessionsEndCounts; secretsListed: HubSecretSettingWritten[] }> {
  const since = request.exposureSince === null ? null : new Date(request.exposureSince);
  // Listed first: a failure leaves nothing ended, and the next read tries again.
  const secretsListed = await steps.listSecrets(request.exposureSince);
  steps.clearKeptCredentials();
  // Codes before computers, so a link in flight is refused where it is
  // written (`hub-relay/computer-store.ts`).
  const linkCodes = steps.voidLinkCodes();
  const computers = await steps.endRelaySecrets(since);
  for (const id of computers.rekeyNeeded) steps.closeComputer(id, false);
  for (const id of computers.dropped) steps.closeComputer(id, true);

  const appliedAt = now().toISOString();
  const { counts, endedSessions } = db.transaction(
    (tx) => {
      const ended = steps.endSignIns(tx);
      const tally: HubSessionsEndCounts = {
        sessions: ended.length,
        apiKeys: steps.revokeApiKeys(tx),
        computersToRekey: computers.rekeyNeeded.length,
        computersDropped: computers.dropped.length,
        linkCodes,
      };
      steps.recordAudit(tx, request, tally);
      steps.storeEpoch(tx, request, appliedAt, secretsListed);
      return { counts: tally, endedSessions: ended };
    },
    { behavior: 'immediate' }
  );

  try {
    steps.committed(endedSessions, request.epoch);
  } catch (err) {
    logger.error('[Hub] Signed everyone out, but closing what they held open failed', {
      error: err instanceof Error ? err.message : 'unknown',
    });
  }
  logger.warn('[Hub] DorkOS Cloud asked this hub to sign everyone out; done', {
    epoch: request.epoch,
    ...counts,
    secretsListed: secretsListed.length,
  });
  return { counts, secretsListed };
}
