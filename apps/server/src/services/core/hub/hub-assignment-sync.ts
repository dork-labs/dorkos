/**
 * A hub reads who it belongs to from DorkOS Cloud, and serves only them
 * (DOR-2934, ADR 261015-042933 §2.1).
 *
 * One read of `GET /v1/hubs/self/assignment` decides what happens:
 *
 * - **pooled** — nobody owns this hub yet. It refuses every request but the
 *   health check, and reads again later. An answer this release does not
 *   understand counts as pooled too, as the contract says: the hub stops
 *   serving until a later read makes sense again.
 * - **assigned, first time** — it pins the owner's account id and issuer to
 *   disk, creates the owner account (no password, no session) through the one
 *   caller the registration policy lets in on a hub (`provisioning`), keeps the address and front-door
 *   proof in memory, confirms the assignment, and starts serving. A hub that
 *   already holds an account but no pin is not a fresh one, and refuses.
 * - **assigned, same owner** — the address, proof or sign-in client may have
 *   changed; it takes the new keys and confirms again.
 * - **assigned, a different owner or issuer** — a fault. The owner never
 *   changes once confirmed, so it refuses and stops serving for good. It
 *   never serves a new owner from the old owner's data.
 * - **not_found after an owner was pinned** — the assignment ended; it stops
 *   serving for good.
 * - **a raised sign-out counter** (`sessionsEndEpoch` above the one applied)
 *   — before it offers the assignment, serves or confirms, the hub stops
 *   serving, waits for the requests it already admitted to finish
 *   (`hub-in-flight.ts`), and signs everyone out (`hub-sessions-end.ts`).
 *   If either fails or the wait runs out, it
 *   keeps refusing with the counter unapplied and runs it all again on the
 *   next read. The confirmation then carries the applied counter and the
 *   secrets saved since the exposure began.
 *
 * A failed request changes nothing: a hub that was serving keeps serving, and
 * one that was not keeps refusing. The owner is
 * matched by account id at one issuer, never by email.
 *
 * @module services/core/hub/hub-assignment-sync
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  HubAssignmentConfirmResponseSchema,
  HubAssignmentSchema,
  V1_ROUTES,
  type HubAssignmentConfirmRequest,
  type HubSecretSettingWritten,
} from '@dork-labs/cloud-api';

import { CloudApiProblemError } from '@dork-labs/cloud-api/client';
import { z } from 'zod';

import { logger } from '../../../lib/logger.js';
import { offerHubAssignment, setHubServingState, type LiveHubAssignment } from './hub-serving.js';
import type { AppliedHubSessionsEnd, HubSessionsEndRequest } from './hub-sessions-end.js';
import { drainHubRequests, hubRequestsInFlight } from './hub-in-flight.js';

/** The owner a hub pinned when it first confirmed an assignment. */
export interface PinnedHubOwner {
  /** The owner's account id at {@link PinnedHubOwner.issuer}. */
  ownerAccountId: string;
  /** The one issuer whose sign-ins this hub accepts. */
  issuer: string;
  /** When the pin was written (ISO 8601). */
  pinnedAt: string;
}

/** What one sync did, for the caller's next wait and for tests. */
export type HubSyncOutcome =
  | { kind: 'pooled'; pollAfterSeconds: number | null }
  | { kind: 'serving'; assignmentId: string }
  | { kind: 'refused' }
  | { kind: 'ended' }
  | { kind: 'unchanged'; reason: 'unlinked' | 'unreadable' | 'failed' };

/** What a sync needs from the rest of the server. */
export interface HubAssignmentSyncDeps {
  /**
   * Read the assignment, unchecked; `null` when this hub holds no Cloud
   * credential. The sync checks the answer, so one it does not understand is
   * treated as the contract says rather than as a failed request.
   */
  readAssignment: () => Promise<unknown>;
  /**
   * Confirm the assignment the hub now serves with, and report the public
   * half of the hub's signing key and, once it has signed everyone out, the
   * counter it applied and the secrets saved since.
   */
  confirm: (
    assignmentId: string,
    signingPublicKey: string,
    sessionsEnd?: HubSessionsEndConfirmFields
  ) => Promise<void>;
  /** Signing everyone out when the service asks (`hub-sessions-end.ts`). */
  sessionsEnd: HubSessionsEndDeps;
  /**
   * The public half of the hub's signing key (`hub-signing-key.ts`), making
   * the pair only when `mayCreate`; `null` when there is none and it may not.
   */
  signingPublicKey: (mayCreate: boolean) => string | null;
  /** Whether the owner account exists yet. */
  ownerExists: () => boolean;
  /** Create the owner account. Runs only while none exists. */
  createOwner: (input: { email: string; name: string }) => Promise<void>;
  /**
   * Link the owner account to the owner's DorkOS account id, so their
   * sign-in finds it (`hub-sign-in.ts`). Idempotent.
   */
  linkOwner: (ownerAccountId: string) => Promise<void>;
  /** The pinned owner, or `null` before the first assignment. */
  readPin: () => PinnedHubOwner | null;
  /** Persist the pinned owner. */
  writePin: (pin: PinnedHubOwner) => void;
  /** The current time. */
  now?: () => Date;
}

/** What the confirmation carries once the hub has signed everyone out. */
export interface HubSessionsEndConfirmFields {
  /** The highest counter applied. */
  sessionsEndEpoch: number;
  /** The secrets saved since the exposure began, by kind and provider only. */
  secretSettingsWrittenSince: HubSecretSettingWritten[];
}

/** What a sync needs to sign everyone out. */
export interface HubSessionsEndDeps {
  /** The counter applied so far, and the secrets listed when it was. */
  applied: () => AppliedHubSessionsEnd;
  /** Sign everyone out; throws, leaving the counter unapplied, on any failure. */
  apply: (request: HubSessionsEndRequest) => Promise<void>;
  /** How long to wait for requests in flight to finish; `hub-in-flight.ts`'s by default. */
  drainTimeoutMs?: number;
}

/** The file a hub pins its owner in, under the data directory. */
export const HUB_OWNER_PIN_FILE = 'hub-owner.json';

/**
 * Read the pinned owner from `<dorkHome>/hub-owner.json`, or `null` when there
 * is none. A file that does not parse counts as a pin that cannot be trusted:
 * it throws, and the hub keeps refusing rather than taking a new owner.
 *
 * @param dorkHome - The DorkOS data directory.
 */
export function readHubOwnerPin(dorkHome: string): PinnedHubOwner | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dorkHome, HUB_OWNER_PIN_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const parsed = JSON.parse(text) as Partial<PinnedHubOwner>;
  if (typeof parsed.ownerAccountId !== 'string' || typeof parsed.issuer !== 'string') {
    throw new Error('The pinned hub owner file is not readable.');
  }
  return {
    ownerAccountId: parsed.ownerAccountId,
    issuer: parsed.issuer,
    pinnedAt: String(parsed.pinnedAt),
  };
}

/**
 * Write the pinned owner to `<dorkHome>/hub-owner.json`, readable only by this
 * user. It holds no secret, but nothing else has a reason to read it. The
 * write is atomic: a crash part-way leaves no pin rather than a torn one,
 * which would lock the hub out for good.
 *
 * @param dorkHome - The DorkOS data directory.
 * @param pin - The owner to pin.
 */
export function writeHubOwnerPin(dorkHome: string, pin: PinnedHubOwner): void {
  fs.mkdirSync(dorkHome, { recursive: true });
  const file = path.join(dorkHome, HUB_OWNER_PIN_FILE);
  const partial = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(partial, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(pin, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(partial, file);
  // The rename itself reaches disk only once the folder's entries do.
  const dir = fs.openSync(dorkHome, 'r');
  try {
    fs.fsyncSync(dir);
  } finally {
    fs.closeSync(dir);
  }
}

/**
 * The owner account's email. Never used to match the owner, who is matched by
 * account id at one issuer; it is only the identifier the local account store
 * requires, on the hub's own address so it can never be anybody's mailbox.
 *
 * @param assignment - The assignment being taken.
 */
export function hubOwnerEmail(assignment: LiveHubAssignment): string {
  return `owner@${new URL(assignment.address).hostname}`;
}

/**
 * Read the assignment once and act on it. See the module doc for each case.
 *
 * @param deps - See {@link HubAssignmentSyncDeps}.
 */
export async function syncHubAssignment(deps: HubAssignmentSyncDeps): Promise<HubSyncOutcome> {
  let pin: PinnedHubOwner | null;
  try {
    pin = deps.readPin();
  } catch (err) {
    logger.error('[Hub] The pinned owner cannot be read; this hub will not serve', {
      error: (err as Error).message,
    });
    setHubServingState({ state: 'refused' });
    return { kind: 'refused' };
  }

  let read: unknown;
  try {
    read = await deps.readAssignment();
  } catch (err) {
    if (err instanceof CloudApiProblemError && err.problem.code === 'not_found' && pin) {
      logger.warn('[Hub] DorkOS Cloud ended this hub`s assignment; it stops serving');
      setHubServingState({ state: 'ended' });
      return { kind: 'ended' };
    }
    logger.warn('[Hub] Could not read this hub`s assignment; nothing changes', {
      error: err instanceof Error ? err.name : 'unknown',
    });
    return { kind: 'unchanged', reason: 'failed' };
  }
  if (read === null) return { kind: 'unchanged', reason: 'unlinked' };

  const parsed = HubAssignmentSchema.safeParse(read);
  if (!parsed.success) {
    // A state a later Cloud added, or a broken answer. The contract says act as
    // pooled: stop serving, and read again soon.
    logger.warn('[Hub] Could not understand this hub`s assignment; it stops serving for now');
    setHubServingState({ state: 'pooled' });
    return { kind: 'unchanged', reason: 'unreadable' };
  }
  const assignment = parsed.data;

  if (assignment.state === 'pooled') {
    if (pin) {
      // An owner was pinned, so this hub was assigned. Pooled again would hand
      // the old owner's data to whoever is assigned next.
      logger.error('[Hub] DorkOS Cloud reports this assigned hub as pooled; it will not serve');
      setHubServingState({ state: 'refused' });
      return { kind: 'refused' };
    }
    setHubServingState({ state: 'pooled' });
    return { kind: 'pooled', pollAfterSeconds: assignment.pollAfterSeconds ?? null };
  }

  if (
    pin &&
    (pin.ownerAccountId !== assignment.ownerAccountId || pin.issuer !== assignment.issuer)
  ) {
    logger.error('[Hub] DorkOS Cloud named a different owner for this hub; it will not serve');
    setHubServingState({ state: 'refused' });
    return { kind: 'refused' };
  }

  // The pin goes first: from here on this hub is this person's, whatever
  // fails next. A crash before the owner account exists leaves the pin, and
  // the next sync creates the account for the same owner.
  if (!pin && deps.ownerExists()) {
    logger.error('[Hub] This hub holds an account it did not pin; it will not serve');
    setHubServingState({ state: 'refused' });
    return { kind: 'refused' };
  }
  // The signing key comes before the pin: a hub with an owner pinned always
  // has the key its owner's Macs pin, and one that has lost it never makes
  // another, which would break every Mac that pinned the first.
  let signingPublicKey: string | null;
  try {
    signingPublicKey = deps.signingPublicKey(!pin);
  } catch (err) {
    logger.error('[Hub] This hub`s signing key cannot be read; it will not serve', {
      error: (err as Error).message,
    });
    setHubServingState({ state: 'refused' });
    return { kind: 'refused' };
  }
  if (!signingPublicKey) {
    logger.error('[Hub] This hub lost the signing key its owner`s Macs pin; it will not serve');
    setHubServingState({ state: 'refused' });
    return { kind: 'refused' };
  }
  if (!pin) {
    deps.writePin({
      ownerAccountId: assignment.ownerAccountId,
      issuer: assignment.issuer,
      pinnedAt: (deps.now?.() ?? new Date()).toISOString(),
    });
  }
  if (!deps.ownerExists()) {
    await deps.createOwner({ email: hubOwnerEmail(assignment), name: 'Owner' });
  }
  await deps.linkOwner(assignment.ownerAccountId);

  const sessionsEnd = await applySessionsEnd(deps.sessionsEnd, assignment);
  if (sessionsEnd === 'failed') {
    setHubServingState({ state: 'starting' });
    return { kind: 'unchanged', reason: 'failed' };
  }

  // The front door may switch to the new proof and address the moment Cloud
  // records the confirmation, before its answer arrives here.
  offerHubAssignment(assignment);
  try {
    await deps.confirm(assignment.assignmentId, signingPublicKey, sessionsEnd ?? undefined);
  } catch (err) {
    if (err instanceof CloudApiProblemError && err.problem.code === 'precondition_failed') {
      // Cloud holds a different signing key for this hub: it is not the key
      // its owner's Macs trust. Stop for good; asking again changes nothing.
      logger.error(
        '[Hub] DorkOS Cloud holds a different signing key for this hub; it will not serve'
      );
      setHubServingState({ state: 'refused' });
      return { kind: 'refused' };
    }
    throw err;
  }
  setHubServingState({ state: 'serving', assignment });
  return { kind: 'serving', assignmentId: assignment.assignmentId };
}

/**
 * Sign everyone out when the assignment's counter is above the one applied,
 * stopping serving first so nothing is answered mid-way, and read what the
 * confirmation carries. `'failed'` when any of it failed: the hub refuses,
 * and the next read tries again.
 */
async function applySessionsEnd(
  deps: HubSessionsEndDeps,
  assignment: LiveHubAssignment
): Promise<HubSessionsEndConfirmFields | null | 'failed'> {
  try {
    let applied = deps.applied();
    const requested = assignment.sessionsEndEpoch ?? 0;
    if (requested > applied.epoch) {
      setHubServingState({ state: 'starting' });
      // Nothing new is admitted now; let what was admitted finish writing first.
      if (!(await drainHubRequests(deps.drainTimeoutMs))) {
        throw new Error(
          `${hubRequestsInFlight()} requests still in flight; trying again on the next read.`
        );
      }
      const request = {
        epoch: requested,
        exposureSince: assignment.sessionsEndExposureSince ?? null,
        assignmentId: assignment.assignmentId,
      };
      await deps.apply(request);
      applied = deps.applied();
    }
    if (applied.epoch === 0) return null;
    return {
      sessionsEndEpoch: applied.epoch,
      secretSettingsWrittenSince: applied.secretsListed,
    };
  } catch (err) {
    logger.error('[Hub] Signing everyone out failed; this hub refuses until it succeeds', {
      error: err instanceof Error ? err.message : 'unknown',
    });
    return 'failed';
  }
}

/**
 * The Cloud calls a hub makes, given a client bound to its instance key.
 *
 * @param client - The `/v1` client, or `null` when this hub holds no key.
 */
export function cloudHubCalls(
  client: {
    get: (path: string, schema: z.ZodUnknown) => Promise<unknown>;
    post: (
      path: string,
      schema: typeof HubAssignmentConfirmResponseSchema,
      init: { body: unknown }
    ) => Promise<unknown>;
  } | null
): Pick<HubAssignmentSyncDeps, 'readAssignment' | 'confirm'> {
  return {
    readAssignment: async () => (client ? client.get(V1_ROUTES.hubAssignment, z.unknown()) : null),
    confirm: async (assignmentId, signingPublicKey, sessionsEnd) => {
      if (!client) throw new Error('This hub holds no DorkOS Cloud credential.');
      const body: HubAssignmentConfirmRequest = {
        assignmentId,
        signingPublicKey,
        ...(sessionsEnd ?? {}),
      };
      await client.post(V1_ROUTES.hubAssignmentConfirm, HubAssignmentConfirmResponseSchema, {
        body,
      });
    },
  };
}
