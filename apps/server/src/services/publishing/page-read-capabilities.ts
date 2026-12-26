/**
 * The page reads (spec `publish-and-share` §8.1, step PS5): the list a copy
 * would hold, the owner's pages, and one page with its versions.
 *
 * | Capability     | Path                      | Tool           | Verb          | Read class |
 * | -------------- | ------------------------- | -------------- | ------------- | ---------- |
 * | `page.preview` | `POST /api/page-previews` | `page_preview` | `page preview`| `local`    |
 * | `page.list`    | `GET /api/pages`          | `page_list`    | `page list`   | `self`     |
 * | `page.get`     | `GET /api/pages/{pageId}` | `page_get`     | `page show`   | `self`     |
 * | `page.opens`   | `GET /api/pages/{pageId}/opens` | (none)   | (none)        | `local`    |
 *
 * `page.list` and `page.get` mark the calling turn as one that read outside
 * words when an answer holds a version a turn that read outside words saved,
 * as the app recorded it (§8.5).
 *
 * @module services/publishing/page-read-capabilities
 */
import type {
  CliSurface,
  HttpSurface,
  McpSurface,
  McpToolHints,
} from '@dorkos/shared/capabilities';
import type { PageAttribution, PageRow } from '@dorkos/shared/publishing-schemas';
import {
  PageDetailSchema,
  PageIdInputSchema,
  PageListInputSchema,
  PageListOutputSchema,
  PageOpensInputSchema,
  PageOpensOutputSchema,
  PagePreviewInputSchema,
  PagePreviewSchema,
} from '@dorkos/shared/publishing-schemas';

import { defineCapability } from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { withPublishClient } from './page-access.js';
import { copyPageSource, isAgentCaller, isPersonCalling } from './page-copy.js';
import { attributionsOf, pageRowWith } from './page-attribution.js';
import type { PageRecord } from './page-records.js';
import { holdsOutsideWords, pageRowOf, versionOf } from './page-view.js';
import type { PublishClient } from './publish-client.js';
import { publishingDepsOf, type PublishingDeps } from './publishing-deps.js';
import { notPublishable, onService } from './publishing-refusals.js';

/**
 * A page door: published as `preview` until the app's publish flow ships
 * (§10.4), never kept by a browser, since answers carry a page's link, and
 * refusing a body `pageId` that is not the path's (§8.1, PP45).
 */
export function pageDoor(
  method: HttpSurface['method'],
  path: string,
  extra: Partial<HttpSurface> = {}
): HttpSurface {
  return { method, path, stability: 'preview', noStore: true, bodyMustMatchPath: true, ...extra };
}

/**
 * A page tool on both MCP servers (§8.1). Every page tool reaches DorkOS
 * Publish, a service outside this install, so each is open-world.
 *
 * @param toolName - The tool's name.
 * @param idempotent - Whether calling it twice with the same input converges.
 */
export function pageTool(toolName: string, idempotent: boolean): McpSurface {
  const annotations: McpToolHints = { openWorldHint: true, idempotentHint: idempotent };
  return { toolName, servers: ['in-session', 'external'], annotations };
}

/**
 * The `dorkos page <subcommand>` verb a page capability answers to (§8.1).
 *
 * @param subcommand - The subcommand under `dorkos page`.
 */
export function pageVerb(subcommand: string): CliSurface {
  return { verb: 'page', subcommand };
}

/**
 * A page DorkOS Publish holds, with the app's record of its source; a page the
 * app has no source for cannot be copied again.
 *
 * @param deps - The capabilities' deps.
 * @param client - The client for this install's key.
 * @param pageId - The page.
 */
export async function recordedPage(deps: PublishingDeps, client: PublishClient, pageId: string) {
  const detail = await onService(() => client.getPage(pageId));
  const record = await deps.records.get(pageId);
  if (!record) throw notPublishable('source_unknown');
  return { detail, record };
}

/** Mark the caller's turn when a record holds words from outside. */
function markWhenOutside(
  deps: PublishingDeps,
  context: CapabilityHandlerContext,
  outside: boolean
): void {
  if (outside) deps.markOutside(context);
}

/** `page.preview`: the list a copy would hold, before anything is sent. */
export const pagePreviewCapability = defineCapability({
  id: 'page.preview',
  title: 'Preview a published page',
  description:
    'List the files a published page would hold, the files left out and why, and the digest ' +
    'to publish with. Give a source (an agent copies from its own folder) or a pageId to copy ' +
    'that page`s source again. Sends nothing.',
  tier: 'observe',
  area: 'pages',
  input: PagePreviewInputSchema,
  output: PagePreviewSchema,
  surfaces: {
    http: pageDoor('post', '/api/page-previews'),
    mcp: pageTool('page_preview', true),
    cli: pageVerb('preview'),
  },
  invoke: async (deps, input, context) => {
    const publishing = publishingDepsOf(deps);
    // The key is checked before any file is read (§8.4).
    return withPublishClient(
      publishing,
      async (client) => {
        if (input.pageId !== undefined) {
          const { detail, record } = await recordedPage(publishing, client, input.pageId);
          const copy = await copyPageSource(publishing, record.source, detail.page.title, context);
          return copy.preview;
        }
        // The schema holds exactly one of `source` and `pageId`.
        return (await copyPageSource(publishing, input.source!, input.title, context)).preview;
      },
      'pages:publish'
    );
  },
});

/** How many of DorkOS Publish's pages one filtered list reads at most. */
const FILTER_CALLS = 10;

/** `page.list`: the owner's published pages, a page at a time. */
export const pageListCapability = defineCapability({
  id: 'page.list',
  title: 'List published pages',
  description:
    'The owner`s published pages: each with its link, who can open it and which version it ' +
    'shows. Private pages open for the owner alone.',
  tier: 'observe',
  area: 'pages',
  input: PageListInputSchema,
  output: PageListOutputSchema,
  surfaces: {
    http: pageDoor('get', '/api/pages'),
    mcp: pageTool('page_list', true),
    cli: pageVerb('list'),
  },
  invoke: async (deps, input, context) => {
    // A person the request does not prove is the owner, such as a room's guest, sees none of
    // the owner's pages, filtered or not (Security, DOR-5776).
    if (context.caller?.kind === 'person' && context.request?.ownerProven !== true) {
      return { items: [], nextCursor: null };
    }
    const publishing = publishingDepsOf(deps);
    const filtered = input.roomId !== undefined || input.agentId !== undefined;
    const matches = (attribution: PageAttribution) =>
      (input.roomId === undefined || attribution.room?.roomId === input.roomId) &&
      (input.agentId === undefined || attribution.publisher?.agentId === input.agentId);
    const items: PageRow[] = [];
    let cursor = input.cursor;
    let calls = 0;
    let records: Readonly<Record<string, PageRecord>> | undefined;
    // A filter reads on through DorkOS Publish's pages until a page's worth match, or a few
    // calls ran: the answer can hold more or fewer rows than the limit.
    do {
      const list = await withPublishClient(publishing, (client) =>
        onService(() =>
          client.listPages({
            ...(cursor ? { cursor } : {}),
            ...(input.limit ? { limit: input.limit } : {}),
          })
        )
      );
      calls += 1;
      cursor = list.nextCursor ?? undefined;
      // One read of the records for the whole list, once DorkOS Publish has answered.
      const all = (records ??= await publishing.records.all());
      const attributionFor = await attributionsOf(
        publishing,
        Object.fromEntries(list.items.map((page) => [page.id, all[page.id]]))
      );
      for (const page of list.items) {
        const row = pageRowOf(page, attributionFor(page.id));
        if (!filtered || matches(row)) items.push(row);
      }
    } while (filtered && cursor && items.length < input.limit && calls < FILTER_CALLS);
    const outside = items.some((row) => holdsOutsideWords(records?.[row.pageId]));
    markWhenOutside(publishing, context, outside);
    return { items, nextCursor: cursor ?? null };
  },
});

/** `page.get`: one page, its versions, the shown version's files and its source. */
export const pageGetCapability = defineCapability({
  id: 'page.get',
  title: 'Read a published page',
  description:
    'One published page: who can open it, its versions (who saved each, from which chat, and ' +
    'when), the files of the version it shows, and what it was copied from.',
  tier: 'observe',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageDetailSchema,
  surfaces: {
    http: pageDoor('get', '/api/pages/{pageId}'),
    mcp: pageTool('page_get', true),
    cli: pageVerb('show'),
  },
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    const { detail, shown } = await withPublishClient(publishing, async (client) => {
      const detail = await onService(() => client.getPage(pageId));
      const shown = await onService(() => client.versionFiles(pageId, detail.page.shownVersion));
      return { detail, shown };
    });
    const record = await publishing.records.get(pageId);
    markWhenOutside(publishing, context, holdsOutsideWords(record));
    return {
      page: await pageRowWith(publishing, detail.page, record),
      versions: detail.versions.map((version) => versionOf(version, record)),
      shownFiles: shown.files.map((file) => ({
        path: file.path,
        size: file.bytes,
        contentType: file.contentType,
      })),
      source: record?.source ?? null,
      // The list names other people's addresses: the owner reads it in the app, no agent does.
      ...(isPersonCalling(context) && !isAgentCaller(context) ? { list: detail.page.list } : {}),
    };
  },
});

/**
 * `page.opens`: who opened one page, newest first (step 5). A link or password
 * opener is never named; a page taken down has no log. The app's Published
 * pages screen reads it; no agent tool does, since it names the people on a
 * page's list.
 */
export const pageOpensCapability = defineCapability({
  id: 'page.opens',
  title: 'Read who opened a published page',
  description:
    'Who opened one published page, newest first: how each got in, and the address of the ' +
    'owner or a list entry. Someone with the link or the password is never named.',
  tier: 'observe',
  area: 'pages',
  input: PageOpensInputSchema,
  output: PageOpensOutputSchema,
  surfaces: { http: pageDoor('get', '/api/pages/{pageId}/opens', { audience: 'person' }) },
  invoke: async (deps, input) => {
    const publishing = publishingDepsOf(deps);
    const log = await withPublishClient(publishing, (client) =>
      onService(() =>
        client.opens(input.pageId, {
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        })
      )
    );
    return {
      items: log.items.map((open) => ({
        at: open.at,
        way: open.way,
        ...(open.email !== undefined ? { email: open.email } : {}),
      })),
      nextCursor: log.nextCursor,
    };
  },
});
