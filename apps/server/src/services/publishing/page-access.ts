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

import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import type { VersionProvenance } from './page-records.js';
import { pageRef } from './page-view.js';
import { createPublishClient, type PublishClient } from './publish-client.js';
import type { PublishingDeps } from './publishing-deps.js';
import { onService, publishingUnavailable } from './publishing-refusals.js';

/**
 * A client for this install's key, or `publishing_unavailable` `no_account`
 * when no key or no service is set.
 *
 * @param deps - The capabilities' deps.
 */
export async function openClient(deps: PublishingDeps): Promise<PublishClient> {
  const baseUrl = deps.serviceUrl();
  const key = await deps.keys.read();
  if (!baseUrl || !key) throw publishingUnavailable('no_account');
  return createPublishClient({ baseUrl, key, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
}

/**
 * A client whose key may do `ability`, checked with the service before anything
 * is copied.
 *
 * @param deps - The capabilities' deps.
 * @param ability - What the call needs.
 */
export async function openClientFor(
  deps: PublishingDeps,
  ability: PublishAbility
): Promise<PublishClient> {
  const client = await openClient(deps);
  const key = await onService(() => client.key());
  if (!hasPublishAbility(key.abilities, ability)) throw publishingUnavailable('key_lacks_ability');
  return client;
}

/**
 * Who is saving a version, and from which turn, as the app records it (§4.2).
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
    readOutsideWords: deps.turnReadOutsideWords(context),
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
}

/** One page audit row: what was done to which page, and what changed. */
export interface PageAuditFacts {
  readonly action: 'page.published' | 'page.updated' | 'page.taken_down';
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
