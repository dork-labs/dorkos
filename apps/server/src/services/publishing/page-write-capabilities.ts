/**
 * The page writes (spec `publish-and-share` §8.1, step PS5): publish a new
 * private page, save a new version from its own source, and take it down.
 *
 * | Capability       | Path                                  | Tool             | Verb             | Direction |
 * | ---------------- | ------------------------------------- | ---------------- | ---------------- | --------- |
 * | `page.publish`   | `POST /api/pages` (`201`, `Location`) | `page_publish`   | `page publish`   | none      |
 * | `page.update`    | `POST /api/pages/{pageId}/versions`   | `page_update`    | `page update`    | none      |
 * | `page.take_down` | `DELETE /api/pages/{pageId}`          | `page_take_down` | `page take-down` | none      |
 *
 * `page.publish` and `page.update` copy again and refuse with `source_changed`,
 * carrying the new list, when the copy is not the list the publisher was shown
 * (`expectDigest`), so nothing is saved. A new page is private: no input sets
 * who may open it. An update that shows new content to people other than the
 * owner (`publishNeedsShare`) is sharing, so it is refused while Published
 * pages is off, from the remote `/mcp` and from a turn that read outside words
 * (the share tools' own rules), and DorkOS Publish's own `sharing_off` or
 * `scope_required` is passed on in a person's words.
 *
 * Once DorkOS Publish has saved a change, the change is done: the audit row is
 * written first, and a failure to save the app's own record of it is logged,
 * never answered as a failure, which would invite the same publish twice.
 *
 * @module services/publishing/page-write-capabilities
 */
import { publishExpectOf, publishNeedsShare } from '@dork-labs/cloud-api';
import {
  PageIdInputSchema,
  PagePublishInputSchema,
  PagePublishOutputSchema,
  PageTakeDownOutputSchema,
  PageUpdateInputSchema,
  PageUpdateOutputSchema,
  type PageRow,
} from '@dorkos/shared/publishing-schemas';

import { logError, logger } from '../../lib/logger.js';
import { callerContext, defineCapability } from '../core/capabilities/capability-definition.js';
import type { CapabilityDeps } from '../core/capabilities/capability-definition.js';
import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
} from '../core/capabilities/registry.js';
import {
  withPublishClient,
  provenanceOf,
  recordPageAudit,
  type PageAuditFacts,
} from './page-access.js';
import { copyPageSource } from './page-copy.js';
import { forgetOwnPageOrigins } from './page-owner-view.js';
import { pageDoor, pageTool, pageVerb, recordedPage } from './page-read-capabilities.js';
import { pageRowFor, pageRowWith } from './page-attribution.js';
import { PublishServiceRefusal, type PublishClient } from './publish-client.js';
import { publishingDepsOf, type PublishingDeps } from './publishing-deps.js';
import { isAgentCaller, isPersonCalling } from './page-copy.js';
import {
  onService,
  pageChanged,
  programCannotPublish,
  serviceRefusal,
  sharedUpdateHeld,
  sharingOff,
  sourceChanged,
} from './publishing-refusals.js';

/**
 * Refuse a program, or a caller no door names, before any work: only a person or
 * an agent publishes, so a program never gets a page that copied nothing (Security, PS5).
 *
 * @param context - Who is calling.
 */
export function onlyPersonOrAgent(
  context: Parameters<typeof isAgentCaller>[0] & Parameters<typeof isPersonCalling>[0]
): void {
  if (!isAgentCaller(context) && !isPersonCalling(context)) throw programCannotPublish();
}

/** Who the audit log says called when the door could name nobody. */
const NOBODY_NAMED = {
  accountId: 'unidentified',
  kind: 'external',
  name: 'Unidentified caller',
} as const;

/**
 * {@link onlyPersonOrAgent} before the permission gate, for `refuseEarly`: a
 * yes could not make the call run, so nobody is asked for one. The gate's own
 * record is skipped with it, so the refusal is recorded here, as the request's
 * program, or as unidentified when the door could name nobody: a request with no
 * credential would otherwise be recorded as the owner's. A record that fails is
 * logged, and the call is refused all the same.
 *
 * @param id - The action's id.
 * @param title - What the action is called.
 */
export function refuseProgramEarly(
  id: string,
  title: string
): (deps: CapabilityDeps, input: unknown, supplied: CapabilityInvocationContext) => Promise<void> {
  return async (deps, _input, supplied) => {
    const context = { ...supplied, ...callerContext(supplied) };
    try {
      onlyPersonOrAgent(context);
    } catch (refusal) {
      try {
        publishingDepsOf(deps).audit(context, {
          ...(context.caller || context.userId !== undefined ? {} : { actor: NOBODY_NAMED }),
          action: 'capability.denied',
          operation: 'execute',
          target: { type: 'capability', id, name: title },
          outcome: 'refused',
          summary: `Was not allowed to run ${title}`,
        });
      } catch (error) {
        logger.warn('[publishing] a refused page call was not recorded', logError(error));
      }
      throw refusal;
    }
  };
}

/**
 * After DorkOS Publish saved a change: write the audit row, then the app's
 * record. A record that fails to save is logged; the call still succeeds.
 *
 * @param deps - The capabilities' deps.
 * @param context - Who is calling.
 * @param facts - The audit row.
 * @param keep - Saves the app's record of the change.
 */
async function afterCommit(
  deps: PublishingDeps,
  context: CapabilityHandlerContext,
  facts: PageAuditFacts,
  keep: () => Promise<void>
): Promise<void> {
  recordPageAudit(deps, context, facts);
  try {
    await keep();
  } catch (error) {
    logger.warn('[publishing] a page change was saved, but not the app’s record of it', {
      action: facts.action,
      pageId: facts.pageId,
      ...logError(error),
    });
  }
}

/**
 * Run a change against a page as last read; a stale read answers
 * `page_changed` carrying the page as it is now (§8.3).
 *
 * @param publishing - The page deps, for the refusal's row.
 * @param client - The client for this install's key.
 * @param pageId - The page.
 * @param run - The change.
 */
export async function againstLivePage<T>(
  publishing: PublishingDeps,
  client: PublishClient,
  pageId: string,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof PublishServiceRefusal) || error.code !== 'page_changed') {
      throw serviceRefusal(error);
    }
    let live: PageRow | undefined;
    try {
      live = await pageRowFor(publishing, (await client.getPage(pageId)).page);
    } catch {
      live = undefined;
    }
    throw pageChanged(live);
  }
}

/** `page.publish`: a new private page, from the list the publisher was shown. */
export const pagePublishCapability = defineCapability({
  id: 'page.publish',
  title: 'Publish a page',
  description:
    'Save a copy of a source as a new published page, private to its owner, and answer its ' +
    'link. Send the digest page.preview answered: when the files changed since, nothing is ' +
    'saved and the new list comes back.',
  tier: 'act',
  area: 'pages',
  input: PagePublishInputSchema,
  approvalDisplayFields: ['source.path', 'source.agentId', 'source.kind', 'title'],
  approvalSubject: { field: 'source.agentId', kind: 'agent' },
  output: PagePublishOutputSchema,
  surfaces: {
    http: pageDoor('post', '/api/pages', { success: 201, location: '/api/pages/{pageId}' }),
    mcp: pageTool('page_publish', false),
    cli: pageVerb('publish'),
  },
  refuseEarly: refuseProgramEarly('page.publish', 'Publish a page'),
  invoke: async (deps, input, context) => {
    onlyPersonOrAgent(context);
    const publishing = publishingDepsOf(deps);
    // A refused Cloud key runs all of this again under a new key: copy, upload, commit.
    const { copy, done } = await withPublishClient(
      publishing,
      async (client) => {
        const copy = await copyPageSource(publishing, input.source, input.title, context);
        if (copy.preview.digest !== input.expectDigest) throw sourceChanged(copy.preview);
        const title = copy.preview.title;
        return { copy, done: await onService(() => client.publish(copy.files, { title })) };
      },
      'pages:publish'
    );
    // A new link may be the first on its origin: the canvas asks Publish again.
    forgetOwnPageOrigins();
    const title = copy.preview.title;
    const pageId = done.page.id;
    const provenance = provenanceOf(publishing, context);
    const facts: PageAuditFacts = {
      action: 'page.published',
      operation: 'create',
      pageId,
      title,
      change: [{ field: 'version', after: done.version.version }],
      summary: `Published “${title}”, private to its owner`,
    };
    await afterCommit(publishing, context, facts, () =>
      publishing.records.saveVersion(pageId, {
        source: copy.source,
        version: done.version.version,
        provenance,
        deleted: done.deletedVersions,
      })
    );
    // Read after the record is kept, so the row names who published it.
    const page = await pageRowFor(publishing, done.page);
    return {
      page,
      pageId: page.pageId,
      ref: page.ref,
      link: page.link,
      audience: 'owner' as const,
      version: 1 as const,
      files: copy.preview.files,
      leftOut: copy.preview.leftOut,
      versionsDeleted: done.deletedVersions,
    };
  },
});

/**
 * The page a card is about, named by its title on DorkOS Publish, with its id
 * beside it. A page that cannot be read leaves the card on the id alone.
 *
 * @param deps - The registry's dependency bag.
 * @param pageId - The page.
 */
export async function pageSubject(deps: CapabilityDeps, pageId: string) {
  try {
    const { page } = await withPublishClient(publishingDepsOf(deps), (client) =>
      client.getPage(pageId)
    );
    return { label: page.title, id: pageId };
  } catch {
    return undefined;
  }
}

/** `page.update`: a new version, copied again from the page's own source. */
export const pageUpdateCapability = defineCapability({
  id: 'page.update',
  title: 'Save a new version of a published page',
  description:
    'Copy a published page`s source again and save it as a new version. Send the digest ' +
    'page.preview answered for the page, and the page as page.get answered it (`expect`). ' +
    'On a shared page, everyone who can open it sees the new version unless one is pinned.',
  tier: 'act',
  area: 'pages',
  input: PageUpdateInputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => pageSubject(deps, pageId),
  output: PageUpdateOutputSchema,
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/versions'),
    mcp: pageTool('page_update', false),
    cli: pageVerb('update'),
  },
  refuseEarly: refuseProgramEarly('page.update', 'Save a new version of a published page'),
  invoke: async (deps, input, context) => {
    onlyPersonOrAgent(context);
    const publishing = publishingDepsOf(deps);
    // A refused Cloud key runs all of this again under a new key, from the read on.
    const { detail, record, done } = await withPublishClient(
      publishing,
      async (client) => {
        const { detail, record } = await recordedPage(publishing, client, input.pageId);
        const copy = await copyPageSource(publishing, record.source, detail.page.title, context);
        if (copy.preview.digest !== input.expectDigest) throw sourceChanged(copy.preview);
        // A pinned page keeps showing its pin, so only an unpinned one shows the new list.
        const page = detail.page;
        const nextShown = page.pinnedVersion === null ? copy.preview.digest : page.shownDigest;
        // Showing people who can open the page something new is sharing it: off while a person
        // has Published pages off. The key's `pages:share` is DorkOS Publish's to check at
        // commit, so nothing is refused here before trying.
        if (publishNeedsShare(page.waysIn, page.shownDigest, nextShown)) {
          if (publishing.sharingOn?.() !== true) throw sharingOff();
          // The share tools' rules hold here too: never from the remote `/mcp`, and never
          // from a turn that read outside words, which has no card for this yet.
          const outside = provenanceOf(publishing, context).readOutsideWords;
          if (outside) publishing.recordMarkRefused(context, 'page.update');
          if (context.mcpServer === 'external' || outside) throw sharedUpdateHeld();
        }
        const done = await againstLivePage(publishing, client, input.pageId, () =>
          client.publish(copy.files, { pageId: input.pageId, expect: input.expect })
        );
        return { detail, record, done };
      },
      'pages:publish'
    );
    const version = done.version.version;
    const provenance = provenanceOf(publishing, context);
    const facts: PageAuditFacts = {
      action: 'page.updated',
      operation: 'modify',
      pageId: input.pageId,
      title: done.page.title,
      change: [
        { field: 'newestVersion', before: input.expect.newestVersion, after: version },
        { field: 'shownVersion', before: detail.page.shownVersion, after: done.page.shownVersion },
      ],
      summary: `Saved version ${version} of “${done.page.title}”`,
    };
    await afterCommit(publishing, context, facts, () =>
      publishing.records.saveVersion(input.pageId, {
        source: record.source,
        version,
        provenance,
        deleted: done.deletedVersions,
      })
    );
    return {
      page: await pageRowFor(publishing, done.page),
      version,
      shown: done.page.shownVersion === version,
      versionsDeleted: done.deletedVersions,
    };
  },
});

/** `page.take_down`: delete a page's files; its link then answers that it is gone. */
export const pageTakeDownCapability = defineCapability({
  id: 'page.take_down',
  title: 'Take a published page down',
  description:
    'Take a published page down: DorkOS Publish deletes its files and its link answers that ' +
    'the page is gone. It follows the Published pages setting, as publishing does. The owner ' +
    'isn’t asked when they do it in the app.',
  tier: 'act',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageTakeDownOutputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => pageSubject(deps, pageId),
  surfaces: {
    http: pageDoor('delete', '/api/pages/{pageId}'),
    // Taking a page down twice leaves it down.
    mcp: pageTool('page_take_down', true),
    cli: pageVerb('take-down'),
  },
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    const detail = await withPublishClient(publishing, async (client) => {
      const detail = await onService(() => client.getPage(pageId));
      await againstLivePage(publishing, client, pageId, () =>
        client.takeDown(pageId, publishExpectOf(detail.page))
      );
      return detail;
    });
    forgetOwnPageOrigins();
    // A take-down can't be undone yet, so its row says whose page it was and whether the
    // turn had read outside words (Security's PS5 ruling; a restore window comes later).
    const actor = provenanceOf(publishing, context);
    // The page is already down: a record that can't be read only leaves the row shorter.
    const record = await publishing.records.get(pageId).catch(() => undefined);
    const savers = new Set(Object.values(record?.versions ?? {}).map((v) => v.savedBy));
    const others = [...savers].filter((r): r is string => r !== null && r !== actor.savedBy);
    const facts: PageAuditFacts = {
      action: 'page.taken_down',
      operation: 'remove',
      pageId,
      title: detail.page.title,
      change: [
        { field: 'page', before: 'published', after: 'taken down' },
        { field: 'turnReadOutsideWords', after: actor.readOutsideWords },
        ...(others.length ? [{ field: 'savedBy', before: others }] : []),
      ],
      summary: `Took “${detail.page.title}” down`,
      refs: others,
    };
    await afterCommit(publishing, context, facts, () => publishing.records.forget(pageId));
    return {
      page: await pageRowWith(publishing, detail.page, record),
      takenDown: true as const,
    };
  },
});
