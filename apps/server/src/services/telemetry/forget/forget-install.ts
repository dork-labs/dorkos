/**
 * "Forget this install" (DOR-5010): give this install a new usage-data id, and
 * ask dorkos.ai to delete what was sent under the old one.
 *
 * The order is what makes it honest:
 *
 * 1. The new id is written first. Every reporter hears it and drops work queued
 *    under the old id, so nothing queued before the forget leaves under either.
 * 2. One request goes to dorkos.ai, carrying the old id and nothing else.
 * 3. Only an accepted request counts. Anything else (offline, a refusal, "not
 *    available yet") puts the old id back, so a forget that wasn't accepted
 *    changes nothing and the app never says "forgotten" for it.
 *
 * It goes even when sharing is off or `DO_NOT_TRACK` is set: it is the
 * person's own request to delete, and it goes only to dorkos.ai. It never
 * runs for an id that went into an account link, whose data only deleting the
 * account removes.
 *
 * @module services/telemetry/forget/forget-install
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { siteUrl } from '@dorkos/shared/links';
import {
  FORGET_INSTALL_AVAILABLE,
  TELEMETRY_FORGET_PATH,
  TelemetryForgetAnswerSchema,
  type TelemetryForgetResult,
  type TelemetryForgetStatus,
} from '@dorkos/shared/telemetry-forget';
import {
  restoreTelemetryId,
  rotateTelemetryId,
  telemetryIdIsSeededInstallId,
  telemetryIdWasLinked,
} from '../../../lib/identity/telemetry-id.js';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';

/** File name (under dorkHome) holding when this install was last forgotten. */
const FORGOTTEN_AT_FILENAME = 'telemetry-id.forgotten-at';

/** How long the request to dorkos.ai may take before it counts as unreachable. */
const FORGET_TIMEOUT_MS = 10_000;

/** What a forget reads and writes. */
export interface ForgetInstallDeps {
  /** The resolved dorkHome path. */
  readonly dorkHome: string;
  /** Whether this computer is linked to a DorkOS account now. */
  readonly isLinked: () => boolean;
  /** Whether this computer has completed a link to an account at any time, now included. */
  readonly hasLinkHistory: () => boolean;
  /** Records one audit event in the request's scope. */
  readonly audit: (input: RecordAuditInput) => void;
  /** Whether this build offers the action; {@link FORGET_INSTALL_AVAILABLE} unless a test says. */
  readonly available?: boolean;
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
 * Whether the action is off for this computer, because the id in use may be
 * merged into an account on dorkos.ai, which would skip the delete:
 *
 * - linked now, or the link can't be read yet (it counts as linked);
 * - or this computer completed a link at some point, and the id in use went
 *   into a link descriptor, or is still the install id it was seeded from
 *   (before this id existed, descriptors carried the install id).
 */
async function isLinkedInstall(deps: ForgetInstallDeps): Promise<boolean> {
  try {
    if (deps.isLinked()) return true;
    if (!deps.hasLinkHistory()) return false;
  } catch {
    return true;
  }
  return (
    (await telemetryIdWasLinked(deps.dorkHome)) ||
    (await telemetryIdIsSeededInstallId(deps.dorkHome))
  );
}

/**
 * What the Privacy & data row needs to draw itself.
 *
 * @param deps - Where the id lives and how to read the link.
 */
export async function forgetInstallStatus(deps: ForgetInstallDeps): Promise<TelemetryForgetStatus> {
  return {
    available: deps.available ?? FORGET_INSTALL_AVAILABLE,
    linked: await isLinkedInstall(deps),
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
  if (await isLinkedInstall(deps)) return { ok: false, reason: 'linked' };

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

  const forgottenAt = (deps.now?.() ?? new Date()).toISOString();
  try {
    await fs.writeFile(path.join(deps.dorkHome, FORGOTTEN_AT_FILENAME), forgottenAt, 'utf8');
  } catch {
    // dorkos.ai accepted and the id changed: that is the answer, with or without the date.
    logger.warn('[TelemetryForget] Could not record when this install was forgotten');
  }
  deps.audit({
    action: 'telemetry.install-forgotten',
    operation: 'remove',
    target: { type: 'telemetry-id', id: idHash(previous) },
    outcome: 'ok',
    visibility: 'admins',
    summary: 'Forgot this install: a new anonymous id, and dorkos.ai asked to delete the old one',
  });
  return { ok: true, forgottenAt };
}

/**
 * Forget this install. One at a time: a second press while one runs gets the
 * same answer.
 *
 * @param deps - Where the id lives, how to read the link, and the audit.
 * @returns Done with its date, or refused with nothing changed.
 */
export function forgetInstall(deps: ForgetInstallDeps): Promise<TelemetryForgetResult> {
  inFlight ??= runForget(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Whether "Forget this install" counts this computer as linked: linked now, or
 * a link waiting for approval, since dorkos.ai may merge the id that link sent
 * before its key arrives here (DOR-5745).
 *
 * @param link - The cloud-link manager, or anything that reads the same.
 */
export function linkedOrLinking(link: {
  isLinked(): boolean;
  getStatus(): { state: string };
}): boolean {
  return link.isLinked() || link.getStatus().state === 'pending';
}
