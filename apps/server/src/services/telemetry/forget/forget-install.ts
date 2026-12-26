/**
 * "Forget this install" (DOR-5010): give this install a new usage-data id, and
 * ask for what was sent under the old one to be deleted. There are two paths,
 * and a computer takes exactly one.
 *
 * **Never linked to an account: dorkos.ai.** The order is what makes it honest:
 *
 * 1. The new id is written first. Every reporter hears it and drops work queued
 *    under the old id, so nothing queued before the forget leaves under either.
 * 2. One request goes to dorkos.ai, carrying the old id and nothing else.
 * 3. Only an accepted request counts. Anything else (offline, a refusal, "not
 *    available yet") puts the old id back, so a forget that wasn't accepted
 *    changes nothing and the app never says "forgotten" for it.
 *
 * It never runs for an id that went into an account link, or for a computer
 * linked now.
 *
 * **Linked now: the account (DOR-5797).** Only while `LINKED_FORGET_ENABLED` is
 * on. While it is off, a computer that is linked, was linked, or has a link
 * waiting for approval is refused as `linked`, before anything is asked or
 * changed. The rest of this describes the switch on. The account side acts only on the id
 * it has on record, and may have none, so the id changes last. Usage data waits
 * while one request goes out with this computer's link key. `requested` puts
 * the new id in use and drops what was queued under the old one; anything else
 * keeps the old id and lets the queue go. The new id joins no account until the
 * next link, so its events are anonymous until then, and forgetting again before
 * that link asks nobody: the account holds nothing under it.
 *
 * The account removes the usage events only: the daily ping and install records
 * dorkos.ai keeps for the old id stay, since only the first path asks for those.
 *
 * Linked once but not now, there is no key to ask with, so it is refused; so is
 * a computer whose link waits for approval.
 *
 * Both go even when sharing is off or `DO_NOT_TRACK` is set: it is the person's
 * own request to delete.
 *
 * @module services/telemetry/forget/forget-install
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { siteUrl } from '@dorkos/shared/links';
import {
  FORGET_INSTALL_AVAILABLE,
  LINKED_FORGET_ENABLED,
  TELEMETRY_FORGET_PATH,
  TelemetryForgetAnswerSchema,
  type TelemetryForgetAccountState,
  type TelemetryForgetResult,
  type TelemetryForgetStatus,
} from '@dorkos/shared/telemetry-forget';
import {
  holdAccountLinkUntilNextLink,
  restoreTelemetryId,
  rotateTelemetryId,
  stageTelemetryIdChange,
  telemetryIdIsSeededInstallId,
  telemetryIdWasLinked,
} from '../../../lib/identity/telemetry-id.js';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';

/** File name (under dorkHome) holding when this install was last forgotten. */
const FORGOTTEN_AT_FILENAME = 'telemetry-id.forgotten-at';

/** How long a forget request may take before it counts as unreachable. */
const FORGET_TIMEOUT_MS = 10_000;

/**
 * What the account side said:
 *
 * - `requested`: it took the request and removes the data.
 * - `not_linked`: it has no record of this id for this link.
 * - `unavailable`: it can't do this yet.
 * - `rate_limited`: this computer asked too often.
 * - `key_refused`: it didn't accept this computer's key.
 * - `unreachable`: nothing usable came back, so it may or may not have taken the request.
 */
type AccountForgetAnswer =
  'requested' | 'not_linked' | 'unavailable' | 'rate_limited' | 'key_refused' | 'unreachable';

/** What a forget reads and writes. */
export interface ForgetInstallDeps {
  /** The resolved dorkHome path. */
  readonly dorkHome: string;
  /** Whether this computer is linked to a DorkOS account now, or a link waits for approval. */
  readonly linkState: () => 'none' | 'linked' | 'linking';
  /** Whether this computer has completed a link to an account at any time, now included. */
  readonly hasLinkHistory: () => boolean;
  /** Asks the account this computer is linked to, with its link key. Never throws. */
  readonly askAccount: (id: string, signal: AbortSignal) => Promise<AccountForgetAnswer>;
  /** Whether a link started now would send this computer's id. */
  readonly linkSendsId: () => boolean;
  /** Records one audit event in the request's scope. */
  readonly audit: (input: RecordAuditInput) => void;
  /** Whether this build offers the action; {@link FORGET_INSTALL_AVAILABLE} unless a test says. */
  readonly available?: boolean;
  /** Whether a linked computer can be forgotten; {@link LINKED_FORGET_ENABLED} unless a test says. */
  readonly linkedAvailable?: boolean;
  /** The fetch to reach dorkos.ai with (tests). */
  readonly fetchImpl?: typeof fetch;
  /** The clock (tests). */
  readonly now?: () => Date;
}

let inFlight: Promise<TelemetryForgetResult> | null = null;

/** A short one-way hash of an id, for the audit log: never the id itself. */
function idHash(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 12);
}

async function readForgottenAt(dorkHome: string): Promise<string | null> {
  try {
    const text = (await fs.readFile(path.join(dorkHome, FORGOTTEN_AT_FILENAME), 'utf8')).trim();
    return Number.isNaN(Date.parse(text)) ? null : new Date(text).toISOString();
  } catch {
    return null;
  }
}

/**
 * Which path a forget takes. Anything unsure counts as joined to an account,
 * because dorkos.ai would skip the delete for an id an account holds:
 *
 * - a link that can't be read yet counts as linked;
 * - a computer that completed a link at some point counts as once linked when
 *   the id in use went into a link descriptor, or is still the install id it
 *   was seeded from (before this id existed, descriptors carried the install id).
 */
async function accountStateOf(deps: ForgetInstallDeps): Promise<TelemetryForgetAccountState> {
  try {
    const link = deps.linkState();
    if (link !== 'none') return link;
    if (!deps.hasLinkHistory()) return 'none';
  } catch {
    return 'linked';
  }
  return (await idMayBeInAccount(deps.dorkHome)) ? 'was_linked' : 'none';
}

/** Whether the id in use went into a link descriptor, or may have (see {@link accountStateOf}). */
async function idMayBeInAccount(dorkHome: string): Promise<boolean> {
  return (await telemetryIdWasLinked(dorkHome)) || (await telemetryIdIsSeededInstallId(dorkHome));
}

/**
 * What the Privacy & data row needs to draw itself.
 *
 * @param deps - Where the id lives and how to read the link.
 */
export async function forgetInstallStatus(deps: ForgetInstallDeps): Promise<TelemetryForgetStatus> {
  return {
    available: deps.available ?? FORGET_INSTALL_AVAILABLE,
    linkedAvailable: deps.linkedAvailable ?? LINKED_FORGET_ENABLED,
    account: await accountStateOf(deps),
    forgottenAt: await readForgottenAt(deps.dorkHome),
  };
}

/** What dorkos.ai said: accepted, not available yet, or nothing usable. */
type DorkosAnswer = 'accepted' | 'unavailable' | 'unreachable';

/** Ask dorkos.ai to delete the old id's data. Only a `202` that says accepted counts. */
async function askDorkosToForget(
  deps: ForgetInstallDeps,
  distinctId: string
): Promise<DorkosAnswer> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(siteUrl(TELEMETRY_FORGET_PATH), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ distinctId }),
      signal: AbortSignal.timeout(FORGET_TIMEOUT_MS),
    });
    const answer = TelemetryForgetAnswerSchema.safeParse(await res.json());
    if (!answer.success) return 'unreachable';
    if (res.status === 202 && answer.data.accepted) return 'accepted';
    return res.status === 503 && !answer.data.accepted ? 'unavailable' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

async function runForget(deps: ForgetInstallDeps): Promise<TelemetryForgetResult> {
  if (!(deps.available ?? FORGET_INSTALL_AVAILABLE)) return { ok: false, reason: 'unavailable' };
  const account = await accountStateOf(deps);
  if (account === 'none') return forgetFromDorkosAi(deps);
  if (!(deps.linkedAvailable ?? LINKED_FORGET_ENABLED)) return { ok: false, reason: 'linked' };
  return account === 'linked' ? forgetFromAccount(deps) : { ok: false, reason: account };
}

/** Never linked: the id changes first, and comes back if dorkos.ai doesn't accept. */
async function forgetFromDorkosAi(deps: ForgetInstallDeps): Promise<TelemetryForgetResult> {
  const { previous } = await rotateTelemetryId(deps.dorkHome);
  const answer = await askDorkosToForget(deps, previous);
  if (answer !== 'accepted') {
    try {
      await restoreTelemetryId(deps.dorkHome, previous);
    } catch {
      // The new id stays in use and nothing was deleted; the refusal still says so.
      logger.warn(
        '[TelemetryForget] Could not put the previous usage-data id back after a refused forget'
      );
    }
    return { ok: false, reason: answer };
  }
  return recordForgotten(
    deps,
    previous,
    'Forgot this install: a new anonymous id, and dorkos.ai asked to delete the old one'
  );
}

/** Linked now: the id changes only once the account side has taken the request. */
async function forgetFromAccount(deps: ForgetInstallDeps): Promise<TelemetryForgetResult> {
  if (!(await idMayBeInAccount(deps.dorkHome))) return { ok: false, reason: 'not_tied' };
  const change = await stageTelemetryIdChange(deps.dorkHome);
  let answer: AccountForgetAnswer | 'linking' = 'unreachable';
  try {
    // A link may have started, carrying this id, while sends already under way finished.
    answer =
      (await accountStateOf(deps)) === 'linking'
        ? 'linking'
        : await deps.askAccount(change.previous, AbortSignal.timeout(FORGET_TIMEOUT_MS));
    if (answer === 'requested') await holdNewIdUntilNextLink(deps.dorkHome);
  } finally {
    await (answer === 'requested' ? change.commit() : change.cancel());
  }
  if (answer === 'not_linked') {
    return { ok: false, reason: deps.linkSendsId() ? 'not_linked' : 'not_linked_sharing_off' };
  }
  if (answer === 'key_refused') {
    // The app may have dropped the refused key meanwhile: then there is no link to renew.
    const account = await accountStateOf(deps);
    return { ok: false, reason: account === 'was_linked' ? account : answer };
  }
  if (answer !== 'requested') return { ok: false, reason: answer };
  return recordForgotten(
    deps,
    change.previous,
    'Forgot this install: a new anonymous id, and the old one’s usage events asked to be removed from the account'
  );
}

/**
 * The new id joined no account, so Privacy & data says the tie waits for the next
 * link. Written before the id changes: a link waiting for this forget starts right
 * after, and must find it there to lift it.
 */
async function holdNewIdUntilNextLink(dorkHome: string): Promise<void> {
  try {
    await holdAccountLinkUntilNextLink(dorkHome);
  } catch {
    // The new id's events are anonymous either way; only that line is missing.
    logger.warn('[TelemetryForget] Could not note that the account link waits for the next link');
  }
}

/** The date and the audit line a done forget leaves. */
async function recordForgotten(
  deps: ForgetInstallDeps,
  previous: string,
  summary: string
): Promise<TelemetryForgetResult> {
  const forgottenAt = (deps.now?.() ?? new Date()).toISOString();
  try {
    await fs.writeFile(path.join(deps.dorkHome, FORGOTTEN_AT_FILENAME), forgottenAt, 'utf8');
  } catch {
    // The request was taken and the id changed: that is the answer, with or without the date.
    logger.warn('[TelemetryForget] Could not record when this install was forgotten');
  }
  deps.audit({
    action: 'telemetry.install-forgotten',
    operation: 'remove',
    target: { type: 'telemetry-id', id: idHash(previous) },
    outcome: 'ok',
    visibility: 'admins',
    summary,
  });
  return { ok: true, forgottenAt };
}

/**
 * Forget this install. One at a time: a second press while one runs gets the
 * same answer.
 *
 * @param deps - Where the id lives, how to read the link, and the audit.
 * @returns Done with its date, or refused with the old id kept.
 */
export function forgetInstall(deps: ForgetInstallDeps): Promise<TelemetryForgetResult> {
  inFlight ??= runForget(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * How "Forget this install" reads the link. A link waiting for approval comes
 * before a key already held: the id that link sent may join an account before
 * its key arrives here (DOR-5745).
 *
 * @param link - The cloud-link manager, or anything that reads the same.
 */
export function forgetLinkState(link: {
  isLinked(): boolean;
  getStatus(): { state: string };
}): 'none' | 'linked' | 'linking' {
  if (link.getStatus().state === 'pending') return 'linking';
  return link.isLinked() ? 'linked' : 'none';
}
