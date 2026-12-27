/**
 * What every page capability does around its own work (spec
 * `publish-and-share` §8.4, §8.6): reach DorkOS Publish with the account's key,
 * or say why this install cannot; name who is saving a version and from which
 * turn; and write the audit row.
 *
 * The key is checked before any file is read: `page.preview`, `page.publish`
 * and `page.update` ask the service which abilities the key has before they
 * copy anything, so a missing or refused key never costs a copy.
 *
 * @module services/publishing/page-access
 */
import { hasPublishAbility, type PublishAbility } from '@dork-labs/cloud-api';
import type { AuditChange, AuditOperation } from '@dorkos/shared/audit-schemas';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';

import { logError, logger } from '../../lib/logger.js';
import { CapabilityToolError } from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import type { VersionProvenance } from './page-records.js';
import { pageRef } from './page-view.js';
import {
  createPublishClient,
  PublishServiceRefusal,
  type PublishClient,
} from './publish-client.js';
import type { PublishingDeps } from './publishing-deps.js';
import type { PublishingKeyEntry } from './publishing-key.js';
import { keyCannotShare, onService, publishingUnavailable } from './publishing-refusals.js';

/** The key this install holds, and where it came from. */
async function keptEntry(deps: PublishingDeps): Promise<PublishingKeyEntry | undefined> {
  if (deps.keys.readEntry) return deps.keys.readEntry();
  const key = await deps.keys.read();
  return key ? { source: 'person', key } : undefined;
}

/** A URL's origin, or `undefined` when it does not parse. */
function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Where one kept key may be sent, or `undefined` when nowhere. A person's key
 * goes to `DORKOS_PUBLISH_URL`. A Cloud key goes only to the origin Cloud gave
 * it with: when `DORKOS_PUBLISH_URL` names another origin, it is not used.
 */
function baseUrlFor(deps: PublishingDeps, entry: PublishingKeyEntry): string | undefined {
  const explicit = deps.serviceUrl();
  if (entry.source === 'person') return explicit;
  if (explicit !== undefined && originOf(explicit) !== originOf(entry.apiOrigin)) return undefined;
  return entry.apiOrigin;
}

/**
 * A fresh key from DorkOS Cloud, as a kept entry; `undefined` when Cloud gave
 * none. Refuses `plan_required` when the account has no active plan now.
 * Calls that overlap share one ask (`cloud-publish-key.ts`), since each ask
 * ends the key before it.
 */
async function fromCloud(deps: PublishingDeps): Promise<PublishingKeyEntry | undefined> {
  const answer = await deps.cloudKey?.fetch();
  if (answer && 'refused' in answer) throw publishingUnavailable(answer.refused);
  return answer ? { source: 'cloud', ...answer } : undefined;
}

/** How long a Cloud key that came back unable to share is not replaced again. */
const CANNOT_SHARE_MS = 10 * 60_000;

/**
 * The Cloud key, per deps, that a replacement for sharing gave back still
 * without `pages:share`, and when. Within {@link CANNOT_SHARE_MS} the account
 * plainly can't share yet, so asking again would only end the key every other
 * page call is using. After it, one more ask, since Cloud may share by then.
 */
const cannotShare = new WeakMap<PublishingDeps, { key: string; at: number }>();

/** Milliseconds now, by the deps' clock. */
function nowMs(deps: PublishingDeps): number {
  return (deps.now ?? (() => new Date()))().getTime();
}

/** Whether a share may replace this Cloud key: not one that just came back unable to. */
function mayRemint(deps: PublishingDeps, key: string): boolean {
  const known = cannotShare.get(deps);
  return !known || known.key !== key || nowMs(deps) - known.at >= CANNOT_SHARE_MS;
}

/**
 * The key to try after `first` failed: a newer one another call kept
 * meanwhile, or else a fresh one from Cloud.
 */
async function nextEntry(
  deps: PublishingDeps,
  first: PublishingKeyEntry
): Promise<PublishingKeyEntry | undefined> {
  const kept = await keptEntry(deps);
  return kept && kept.key !== first.key ? kept : fromCloud(deps);
}

/**
 * Whether DorkOS Publish refused the key itself: `invalid_token` or
 * `unauthenticated`, as thrown or as the capability's `key_refused`.
 */
function keyRefused(error: unknown): boolean {
  if (error instanceof PublishServiceRefusal) {
    return error.code === 'invalid_token' || error.code === 'unauthenticated';
  }
  return (
    error instanceof CapabilityToolError &&
    (error.payload as { reason?: unknown }).reason === 'key_refused'
  );
}

/** Whether a capability refused because the key lacks the ability the work needs. */
function lacksAbility(error: unknown): boolean {
  return (
    error instanceof CapabilityToolError &&
    (error.payload as { reason?: unknown }).reason === 'key_lacks_ability'
  );
}

/** One run of a capability's work with one kept key. */
async function runWith<T>(
  deps: PublishingDeps,
  entry: PublishingKeyEntry,
  work: (client: PublishClient) => Promise<T>,
  ability: PublishAbility | undefined
): Promise<T> {
  const baseUrl = baseUrlFor(deps, entry);
  if (!baseUrl) throw publishingUnavailable('no_account');
  const client = createPublishClient({
    baseUrl,
    key: entry.key,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  if (ability) {
    // The key is checked before any file is read (§8.4).
    const key = await onService(() => client.key());
    if (!hasPublishAbility(key.abilities, ability)) {
      throw ability === 'pages:share'
        ? keyCannotShare()
        : publishingUnavailable('key_lacks_ability');
    }
  }
  return work(client);
}

/**
 * Run a capability's work against DorkOS Publish with this install's key, or
 * refuse `publishing_unavailable` `no_account` when it has none it may use.
 *
 * On an install linked to DorkOS Cloud with no key kept, Cloud is asked for one
 * first. When the service refuses a Cloud key, the whole work runs once more
 * from the start under a new key, never a single request inside it: DorkOS
 * Publish refuses a key before any write. A newer key another call kept
 * meanwhile is used before Cloud is asked again, since each ask ends the key
 * before it. A second refusal, and any refusal of a person's key, stands.
 * When Cloud answers that the account needs an active plan, that is the
 * refusal, `plan_required`, at the first ask or the second.
 *
 * @param deps - The capabilities' deps.
 * @param work - What the capability does with the client.
 * @param ability - What the key must be able to do, checked before `work` runs.
 */
export async function withPublishClient<T>(
  deps: PublishingDeps,
  work: (client: PublishClient) => Promise<T>,
  ability?: PublishAbility
): Promise<T> {
  const first = (await keptEntry(deps)) ?? (await fromCloud(deps));
  if (!first) throw publishingUnavailable('no_account');
  try {
    return await runWith(deps, first, work, ability);
  } catch (error) {
    if (first.source !== 'cloud' || !deps.cloudKey) throw error;
    // A Cloud key's abilities are fixed when it is issued, so a key kept from before the
    // account could share never gains `pages:share`: ask Cloud once for a new one, which
    // ends the old (C2). A new key that still lacks it is the refusal; nothing asks again.
    // A publish still running on the ended key is refused, and takes the newer kept key.
    const remint = ability === 'pages:share' && lacksAbility(error) && mayRemint(deps, first.key);
    if (!keyRefused(error) && !remint) throw error;
    const next = await nextEntry(deps, first);
    if (!next) throw error;
    try {
      return await runWith(deps, next, work, ability);
    } catch (again) {
      if (remint && lacksAbility(again)) cannotShare.set(deps, { key: next.key, at: nowMs(deps) });
      throw again;
    }
  }
}

/**
 * The room to stamp on a version. The page is already saved on DorkOS Publish
 * when this runs, so a lookup that fails must not fail the call: it leaves the
 * stamp out, and the room is worked out when the page is read.
 */
function roomStamp(
  deps: PublishingDeps,
  sessionId: string | undefined
): Pick<VersionProvenance, 'room'> {
  if (!sessionId) return { room: null };
  try {
    const roomId = deps.pageRoomIdOf(sessionId);
    return { room: roomId ? dorkReferenceOrNull('room', roomId) : null };
  } catch (error) {
    logger.warn('[publishing] could not read which room a page counts for', logError(error));
    return {};
  }
}

/**
 * Who is saving a version, and from which turn, as the app records it (§4.2).
 * The room is worked out now, from the calling chat alone, and kept: a seat
 * that later moves to another chat does not take the page's room with it.
 *
 * @param deps - The capabilities' deps.
 * @param context - Who is calling.
 */
export function provenanceOf(
  deps: PublishingDeps,
  context: CapabilityHandlerContext
): VersionProvenance {
  const agentId = context.identity ? deps.agentIdOf(context.identity.agentPath) : undefined;
  const savedBy = agentId
    ? dorkReferenceOrNull('agent', agentId)
    : context.userId
      ? dorkReferenceOrNull('person', context.userId)
      : null;
  return {
    savedBy,
    chat: context.sessionId ? dorkReferenceOrNull('chat', context.sessionId) : null,
    ...roomStamp(deps, context.sessionId),
    readOutsideWords: deps.turnReadOutsideWords(context),
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
}

/** One page audit row: what was done to which page, and what changed. */
export interface PageAuditFacts {
  readonly action:
    | 'page.published'
    | 'page.updated'
    | 'page.taken_down'
    | 'page.shared'
    | 'page.password_changed'
    | 'page.unshared';
  readonly operation: AuditOperation;
  readonly pageId: string;
  readonly title: string;
  readonly change: readonly AuditChange[];
  readonly summary: string;
  /** More `dork:` references to link, such as who saved a page another caller took down. */
  readonly refs?: readonly string[];
}

/**
 * Record one page change (§8.6): `target_type` `page`, the page's reference
 * and, from a turn, its chat's reference in `links.refs`. Never the key, a
 * link or a file's contents.
 *
 * @param deps - The capabilities' deps.
 * @param context - Who is calling.
 * @param facts - What happened.
 */
export function recordPageAudit(
  deps: PublishingDeps,
  context: CapabilityHandlerContext,
  facts: PageAuditFacts
): void {
  const chat = context.sessionId ? dorkReferenceOrNull('chat', context.sessionId) : null;
  deps.audit(context, {
    action: facts.action,
    operation: facts.operation,
    target: { type: 'page', id: facts.pageId, name: facts.title },
    outcome: 'ok',
    change: [...facts.change],
    links: {
      refs: [pageRef(facts.pageId), ...(chat ? [chat] : []), ...(facts.refs ?? [])],
      ...(context.approval?.via === 'approval' ? { approvalId: context.approval.approvalId } : {}),
    },
    visibility: 'space',
    summary: facts.summary,
  });
}
