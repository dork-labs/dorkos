/**
 * Sharing a page (spec `publish-and-share` §9, steps PS6 and Publish MVP step
 * 5): turn the password or the link on, ask for a new password, and stop sharing.
 *
 * | Capability            | Path                                    | Tool                  |
 * | --------------------- | --------------------------------------- | --------------------- |
 * | `page.share_password` | `POST /api/pages/{pageId}/password`     | `page_share_password` |
 * | `page.share_link`     | `POST /api/pages/{pageId}/shared-link`  | `page_share_link`     |
 * | `page.new_password`   | `POST /api/pages/{pageId}/new-password` | `page_new_password`   |
 * | `page.list_add`       | `POST /api/pages/{pageId}/list-entries` | `page_list_add`       |
 * | `page.unshare`        | `POST /api/pages/{pageId}/unshare`      | `page_unshare`        |
 *
 * Security's ruling (Dec 12) sets the shape:
 *
 * - **Only this install's own key shares.** The calls go through
 *   {@link withPublishClient}, the install's key and nothing else. A program is
 *   refused, and the tools sit on the in-session server alone, never on the
 *   remote `/mcp`.
 * - **A marked turn asks first.** All five are in `HELD_IN_A_MARKED_TURN`, so a
 *   turn that read words from outside the team gets a card for each; an
 *   unmarked turn, a person's or an agent's, runs with none. A chat its owner
 *   set to Full asks nobody (DOR-3394), so there it runs and Activity says so.
 * - **Every change is on the record.** One audit row each, naming the page, who
 *   did it (a person, or an agent and its chat) and whether the turn was
 *   marked. The password is never in a row, a log or an agent's answer: only a
 *   person calling from the app receives it, once.
 * - **A page that changed meanwhile is read again, and the call sent once more**
 *   against it. A second change in between is the refusal, `page_changed`.
 * - **Sharing is off while a person has Published pages off**
 *   (`publishedPages.enabled`, on by default since 0.153.2), so nothing asks
 *   DorkOS Cloud for a key that can share then.
 *   Stopping a share always works: taking one back is the safe direction. It
 *   needs only `pages:narrow`, so it never asks Cloud to replace a key.
 *
 * @module services/publishing/page-share-capabilities
 */
import { publishExpectOf, type PublishPage } from '@dork-labs/cloud-api';
import type { McpSurface } from '@dorkos/shared/capabilities';
import {
  PageIdInputSchema,
  PageListAddInputSchema,
  PageListAddOutputSchema,
  PageShareOutputSchema,
} from '@dorkos/shared/publishing-schemas';

import {
  defineCapability,
  type CapabilityDeps,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { provenanceOf, recordPageAudit, withPublishClient } from './page-access.js';
import { isAgentCaller, isPersonCalling } from './page-copy.js';
import { pageDoor } from './page-read-capabilities.js';
import { pageRowFor } from './page-attribution.js';
import {
  againstLivePage,
  onlyPersonOrAgent,
  pageSubject,
  refuseProgramEarly,
} from './page-write-capabilities.js';
import { publishingDepsOf, type PublishingDeps } from './publishing-deps.js';
import { PublishServiceRefusal, type PublishClient } from './publish-client.js';
import {
  linkAlreadyOn,
  onService,
  passwordState,
  serviceRefusal,
  sharingOff,
} from './publishing-refusals.js';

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

/**
 * The page a card names. While sharing is off the call is refused anyway, so
 * the card names the page by id and nothing asks DorkOS Publish or Cloud.
 *
 * @param deps - The registry's dependency bag.
 * @param pageId - The page.
 */
function shareSubject(deps: CapabilityDeps, pageId: string) {
  return publishingDepsOf(deps).sharingOn?.() === true
    ? pageSubject(deps, pageId)
    : Promise.resolve(undefined);
}

/**
 * Send one share call against the page as just read; when the page changed in
 * between, read it again and send the call once more (step 5). A second change
 * is the refusal, with the page as it is now.
 *
 * @param publishing - The page deps, for the refusal's row.
 * @param client - The client for this install's key.
 * @param pageId - The page.
 * @param attempt - The call, against the page as read. It checks the page first.
 */
async function againstFreshPage<T>(
  publishing: PublishingDeps,
  client: PublishClient,
  pageId: string,
  attempt: (page: PublishPage) => Promise<T>
): Promise<T> {
  const { page } = await onService(() => client.getPage(pageId));
  try {
    return await attempt(page);
  } catch (error) {
    if (!(error instanceof PublishServiceRefusal) || error.code !== 'page_changed') {
      throw serviceRefusal(error);
    }
  }
  const { page: again } = await onService(() => client.getPage(pageId));
  return againstLivePage(publishing, client, pageId, () => attempt(again));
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
  describeApprovalSubject: (deps, { pageId }) => shareSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/password'),
    mcp: shareTool('page_share_password'),
  },
  refuseEarly: refuseProgramEarly('page.share_password', 'Share a published page with a password'),
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    const answer = await withPublishClient(
      publishing,
      (client) =>
        againstFreshPage(publishing, client, pageId, (page) => {
          passwordState(page, 'off');
          return client.setWays(pageId, { password: true }, publishExpectOf(page));
        }),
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
      page: await pageRowFor(publishing, answer.page),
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
  describeApprovalSubject: (deps, { pageId }) => shareSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/new-password'),
    mcp: shareTool('page_new_password'),
  },
  refuseEarly: refuseProgramEarly('page.new_password', 'Give a shared page a new password'),
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    const answer = await withPublishClient(
      publishing,
      (client) =>
        againstFreshPage(publishing, client, pageId, (page) => {
          passwordState(page, 'on');
          return client.newPassword(pageId, publishExpectOf(page));
        }),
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
      page: await pageRowFor(publishing, answer.page),
      ...(passwordGoesTo(context) ? { password: answer.password } : {}),
    };
  },
});

/**
 * `page.share_link`: let anyone with the page's link open it. Turning the link
 * on turns the password off and ends the passes it gave.
 */
export const pageShareLinkCapability = defineCapability({
  id: 'page.share_link',
  title: 'Share a published page by link',
  description:
    'Let anyone with a published page`s link open it. This turns its password off, so ' +
    'people who opened it with the password need the link instead. Stop with page_unshare.',
  tier: 'act',
  area: 'pages',
  input: PageIdInputSchema,
  output: PageShareOutputSchema,
  approvalDisplayFields: ['pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => shareSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/shared-link'),
    mcp: shareTool('page_share_link'),
  },
  refuseEarly: refuseProgramEarly('page.share_link', 'Share a published page by link'),
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    // The page as last read before the change, for the row: whether its password was on.
    let before: PublishPage | undefined;
    const answer = await withPublishClient(
      publishing,
      (client) =>
        againstFreshPage(publishing, client, pageId, (page) => {
          if (page.waysIn.link) throw linkAlreadyOn();
          before = page;
          return client.setWays(pageId, { link: true }, publishExpectOf(page));
        }),
      'pages:share'
    );
    recordPageAudit(publishing, context, {
      action: 'page.shared',
      operation: 'modify',
      pageId,
      title: answer.page.title,
      change: [
        { field: 'link', before: 'off', after: 'on' },
        ...(before?.waysIn.password ? [{ field: 'password', before: 'on', after: 'off' }] : []),
        markedChange(publishing, context),
      ],
      summary: `Shared “${answer.page.title}” with anyone who has the link`,
    });
    return { page: await pageRowFor(publishing, answer.page) };
  },
});

/**
 * `page.list_add`: let one email address, or anyone at one domain, open the
 * page. The row names the kind added, never the address: an agent reads the
 * audit log, and a page's list is answered only to a person. The card in a
 * marked turn does name the address, because who gets in is the person's
 * decision; it is the one entry the asking turn already holds.
 */
export const pageListAddCapability = defineCapability({
  id: 'page.list_add',
  title: 'Let an email address or domain open a published page',
  description:
    'Let one email address, or anyone with mail at one domain, open a published page. ' +
    'They sign in with that address. Nothing takes one entry off yet: page_unshare ' +
    'stops every way in at once.',
  tier: 'act',
  area: 'pages',
  input: PageListAddInputSchema,
  output: PageListAddOutputSchema,
  // Who gets in is the decision, so the card names it first.
  approvalDisplayFields: ['add.value', 'add.kind', 'pageId'],
  approvalSubject: { field: 'pageId', kind: 'page' },
  describeApprovalSubject: (deps, { pageId }) => shareSubject(deps, pageId),
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/list-entries'),
    mcp: shareTool('page_list_add'),
  },
  refuseEarly: refuseProgramEarly(
    'page.list_add',
    'Let an email address or domain open a published page'
  ),
  invoke: async (deps, { pageId, add }, context) => {
    const publishing = publishingDepsOf(deps);
    mayShare(publishing, context);
    // How long the list was as last read, so an entry already on it leaves no row.
    let before = 0;
    const answer = await withPublishClient(
      publishing,
      (client) =>
        againstFreshPage(publishing, client, pageId, (page) => {
          before = page.list.length;
          return client.addListEntry(pageId, add, publishExpectOf(page));
        }),
      'pages:share'
    );
    // The service keeps an entry in lower case; answer it as kept.
    const added = answer.page.list.find(
      (entry) => entry.kind === add.kind && entry.value === add.value.toLowerCase()
    ) ?? { kind: add.kind, value: add.value.toLowerCase() };
    if (answer.page.list.length === before) {
      return { page: await pageRowFor(publishing, answer.page), added };
    }
    recordPageAudit(publishing, context, {
      action: 'page.shared',
      operation: 'modify',
      pageId,
      title: answer.page.title,
      change: [{ field: 'list', after: `+1 ${add.kind}` }, markedChange(publishing, context)],
      summary:
        add.kind === 'domain'
          ? `Let anyone at a domain open “${answer.page.title}”`
          : `Let one email address open “${answer.page.title}”`,
    });
    return {
      page: await pageRowFor(publishing, answer.page),
      added,
      ...(answer.notice ? { notice: answer.notice } : {}),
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
  refuseEarly: refuseProgramEarly('page.unshare', 'Stop sharing a published page'),
  invoke: async (deps, { pageId }, context) => {
    const publishing = publishingDepsOf(deps);
    // Taking a share back is the safe direction, so it works with the experiment off.
    onlyPersonOrAgent(context);
    // The page before and as last answered, kept outside the work so a call that
    // fails partway still leaves a row for the ways it did turn off.
    const seen: { before?: PublishPage; now?: PublishPage } = {};
    const record = (done: boolean) => {
      const { before, now } = seen;
      if (!before || !now) return;
      const was = waysOf(before);
      const left = waysOf(now);
      if (was.length === left.length) return;
      recordPageAudit(publishing, context, {
        action: 'page.unshared',
        operation: 'modify',
        pageId,
        title: now.title,
        change: [{ field: 'waysIn', before: was, after: left }, markedChange(publishing, context)],
        summary: done
          ? `Stopped sharing “${now.title}”`
          : `Partly stopped sharing “${now.title}”: ${left.join(', ')} still on`,
      });
    };
    let after: PublishPage;
    try {
      after = await withPublishClient(
        publishing,
        async (client) => {
          const { page: start } = await onService(() => client.getPage(pageId));
          seen.before = seen.now = start;
          let current = start;
          // Each call answers the page after it, so the next is sent against that.
          const step = async (change: (page: PublishPage) => Promise<{ page: PublishPage }>) => {
            const against = current;
            current = (await againstLivePage(publishing, client, pageId, () => change(against)))
              .page;
            seen.now = current;
          };
          if (current.waysIn.link) {
            await step((p) => client.setWays(pageId, { link: false }, publishExpectOf(p)));
          }
          if (current.waysIn.password) {
            await step((p) => client.setWays(pageId, { password: false }, publishExpectOf(p)));
          }
          for (const entry of start.list) {
            await step((p) => client.removeListEntry(pageId, entry, publishExpectOf(p)));
          }
          return current;
        },
        'pages:narrow'
      );
    } catch (error) {
      record(false);
      throw error;
    }
    record(true);
    return { page: await pageRowFor(publishing, after) };
  },
});
