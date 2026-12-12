/**
 * Sharing a page by password (spec `publish-and-share` §9, step PS6, password
 * only): turn the password on, ask for a new one, and stop sharing.
 *
 * | Capability           | Path                                    | Tool                 |
 * | -------------------- | --------------------------------------- | -------------------- |
 * | `page.share_password` | `POST /api/pages/{pageId}/password`     | `page_share_password` |
 * | `page.new_password`  | `POST /api/pages/{pageId}/new-password` | `page_new_password`  |
 * | `page.unshare`       | `POST /api/pages/{pageId}/unshare`      | `page_unshare`       |
 *
 * Security's ruling (Dec 12) sets the shape:
 *
 * - **Only this install's own key shares.** The calls go through
 *   {@link withPublishClient}, the install's key and nothing else. A program is
 *   refused, and the tools sit on the in-session server alone, never on the
 *   remote `/mcp`.
 * - **A marked turn asks first.** All three are in `HELD_IN_A_MARKED_TURN`, so a
 *   turn that read words from outside the team gets a card for each; an
 *   unmarked turn, a person's or an agent's, runs with none.
 * - **Every change is on the record.** One audit row each, naming the page, who
 *   did it (a person, or an agent and its chat) and whether the turn was
 *   marked. The password is never in a row, a log or an agent's answer: only a
 *   person calling from the app receives it, once.
 * - **Off until the experiment is on** (`publishedPages.enabled`), so nothing
 *   asks DorkOS Cloud for a new key before sharing is live.
 *
 * @module services/publishing/page-share-capabilities
 */
import { publishExpectOf, type PublishPage } from '@dork-labs/cloud-api';
import type { McpSurface } from '@dorkos/shared/capabilities';
import { PageIdInputSchema, PageShareOutputSchema } from '@dorkos/shared/publishing-schemas';

import { defineCapability } from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { provenanceOf, recordPageAudit, withPublishClient } from './page-access.js';
import { isAgentCaller, isPersonCalling } from './page-copy.js';
import { pageDoor } from './page-read-capabilities.js';
import { pageRowOf } from './page-view.js';
import { againstLivePage, onlyPersonOrAgent, pageSubject } from './page-write-capabilities.js';
import { publishingDepsOf, type PublishingDeps } from './publishing-deps.js';
import { onService, passwordState, sharingOff } from './publishing-refusals.js';

/**
 * A share tool, on the in-session server only: the remote `/mcp` never shares
 * (Security, Dec 12). Every share call reaches DorkOS Publish, so it is open-world.
 *
 * @param toolName - The tool's name.
 */
function shareTool(toolName: string): McpSurface {
  return {
    toolName,
    servers: ['in-session'],
    annotations: { openWorldHint: true, idempotentHint: false },
  };
}

/**
 * Whether a new password may be answered to this caller: a person in the app,
 * never an agent's turn, whose answer becomes a tool result.
 *
 * @param context - Who is calling.
 */
function passwordGoesTo(context: CapabilityHandlerContext): boolean {
  return isPersonCalling(context) && !isAgentCaller(context);
}

/**
 * Refuse before any call when sharing is off, or the caller is a program.
 *
 * @param deps - The capabilities' deps.
 * @param context - Who is calling.
 */
function mayShare(deps: PublishingDeps, context: CapabilityHandlerContext): void {
  if (deps.sharingOn?.() !== true) throw sharingOff();
  onlyPersonOrAgent(context);
}

/** What the turn was, for the row: whether it had read words from outside the team. */
function markedChange(deps: PublishingDeps, context: CapabilityHandlerContext) {
  return { field: 'turnReadOutsideWords', after: provenanceOf(deps, context).readOutsideWords };
}

/** `page.share_password`: let anyone with a new password open the page. */
export const pageSharePasswordCapability = defineCapability({
  id: 'page.share_password',
  title: 'Share a published page with a password',
  description:
    'Turn on a password for a published page, so anyone with it can open the page. ' +
    'An agent never receives the password: the owner reads a new one in Published pages.',
  tier: 'act',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageShareOutputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => pageSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/password'),
    mcp: shareTool('page_share_password'),
  },
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    const answer = await withPublishClient(
      publishing,
      async (client) => {
        const { page } = await onService(() => client.getPage(pageId));
        passwordState(page, 'off');
        return againstLivePage(client, pageId, () =>
          client.setWays(pageId, { password: true }, publishExpectOf(page))
        );
      },
      'pages:share'
    );
    recordPageAudit(publishing, context, {
      action: 'page.shared',
      operation: 'modify',
      pageId,
      title: answer.page.title,
      change: [
        { field: 'password', before: 'off', after: 'on' },
        markedChange(publishing, context),
      ],
      summary: `Shared “${answer.page.title}” with a password`,
    });
    return {
      page: pageRowOf(answer.page),
      ...(answer.password && passwordGoesTo(context) ? { password: answer.password } : {}),
    };
  },
});

/** `page.new_password`: replace a shared page's password; the old one stops working. */
export const pageNewPasswordCapability = defineCapability({
  id: 'page.new_password',
  title: 'Give a shared page a new password',
  description:
    'Make a new password for a published page whose password is on. The old one stops working. ' +
    'An agent never receives the password: the owner reads it in Published pages.',
  tier: 'act',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageShareOutputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => pageSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/new-password'),
    mcp: shareTool('page_new_password'),
  },
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    const answer = await withPublishClient(
      publishing,
      async (client) => {
        const { page } = await onService(() => client.getPage(pageId));
        passwordState(page, 'on');
        return againstLivePage(client, pageId, () =>
          client.newPassword(pageId, publishExpectOf(page))
        );
      },
      'pages:share'
    );
    recordPageAudit(publishing, context, {
      action: 'page.password_changed',
      operation: 'modify',
      pageId,
      title: answer.page.title,
      change: [
        { field: 'passwordGeneration', after: answer.page.passwordGeneration },
        markedChange(publishing, context),
      ],
      summary: `Gave “${answer.page.title}” a new password`,
    });
    return {
      page: pageRowOf(answer.page),
      ...(passwordGoesTo(context) ? { password: answer.password } : {}),
    };
  },
});

/** The ways in a page has beyond its owner, in words for a row. */
function waysOf(page: PublishPage): string[] {
  return [
    ...(page.waysIn.link ? ['link'] : []),
    ...(page.waysIn.password ? ['password'] : []),
    ...(page.list.length > 0 ? ['list'] : []),
  ];
}

/** `page.unshare`: only the owner can open the page again. */
export const pageUnshareCapability = defineCapability({
  id: 'page.unshare',
  title: 'Stop sharing a published page',
  description:
    'Stop sharing a published page: turn off its link and password and empty its list, ' +
    'so only its owner can open it.',
  tier: 'act',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageShareOutputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => pageSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/unshare'),
    mcp: shareTool('page_unshare'),
  },
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    const { before, after } = await withPublishClient(
      publishing,
      async (client) => {
        const { page: start } = await onService(() => client.getPage(pageId));
        // Each call answers the page after it, so the next is sent against that.
        let page = start;
        if (page.waysIn.link) {
          const next = page;
          page = (
            await againstLivePage(client, pageId, () =>
              client.setWays(pageId, { link: false }, publishExpectOf(next))
            )
          ).page;
        }
        if (page.waysIn.password) {
          const next = page;
          page = (
            await againstLivePage(client, pageId, () =>
              client.setWays(pageId, { password: false }, publishExpectOf(next))
            )
          ).page;
        }
        for (const entry of start.list) {
          const next = page;
          page = (
            await againstLivePage(client, pageId, () =>
              client.removeListEntry(pageId, entry, publishExpectOf(next))
            )
          ).page;
        }
        return { before: start, after: page };
      },
      'pages:narrow'
    );
    const ways = waysOf(before);
    if (ways.length > 0) {
      recordPageAudit(publishing, context, {
        action: 'page.unshared',
        operation: 'modify',
        pageId,
        title: after.title,
        change: [{ field: 'waysIn', before: ways, after: [] }, markedChange(publishing, context)],
        summary: `Stopped sharing “${after.title}”`,
      });
    }
    return { page: pageRowOf(after) };
  },
});
