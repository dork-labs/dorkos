/**
 * `page.view_token`: the owner turns the canvas's stable address for one of
 * their own pages (`/api/pages/<pageId>/view`) into a frame (project
 * canvas-html).
 *
 * | Capability        | Path                                  | Tool   | Verb   |
 * | ----------------- | ------------------------------------- | ------ | ------ |
 * | `page.view_token` | `POST /api/pages/{pageId}/view-token` | (none) | (none) |
 *
 * **The install's owner only** (`http.callerBar: 'account-owner'`): an agent
 * that names itself, an approval token, an API key, and a person signed in to
 * another account are refused `403` before anything is copied, on the REST path
 * and on `/invoke`. Below the mount a call has no pass and is refused. There is
 * no MCP tool, so no agent reaches it through its tools.
 *
 * One residual, while login is off: the bar can only tell an agent by the
 * header it sends, so a local shell on this computer that calls the route
 * without its agent header counts as the person at the computer, the owner.
 * That shell could already read the page's source folder, so it learns nothing
 * new; with login on, it needs the owner's session.
 *
 * Only a person's own computer answers: a hub and an agent computer refuse it
 * `not_found`, as the serve route does.
 *
 * It makes a fresh copy through the publish copy maker (`page-owner-view.ts`)
 * and answers a 30-minute address into that copy, served by the hand route
 * `GET /api/page-views/:token/*`.
 *
 * @module services/publishing/page-view-token-capability
 */
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import { PageIdInputSchema } from '@dorkos/shared/publishing-schemas';
import { z } from 'zod';

import { currentServerRole } from '../../lib/server-role.js';
import { defineCapability } from '../core/capabilities/capability-definition.js';
import { ownPageCopy, PAGE_VIEW_PATH_PREFIX, pageViewTokenSigner } from './page-owner-view.js';
import { pageDoor } from './page-read-capabilities.js';
import { publishingDepsOf } from './publishing-deps.js';
import { pageNotFound } from './publishing-refusals.js';

/** What both of the owner bar's refusals say. */
const OWNER_ONLY_VIEW: AccountOwnerCopy = {
  personOnly: 'This page is private. Open it in your browser.',
  ownerOnly: 'This page is private. Open it in your browser.',
};

/** `page.view_token`'s answer. */
const PageViewTokenOutputSchema = z.object({
  url: z.string().describe('Where the copy is served, for 30 minutes: `/api/page-views/<token>/`.'),
  matchesPublished: z.boolean().describe('Whether the copy is the version the page shows now.'),
});

/** `page.view_token`: a short-lived address into a fresh copy of the owner's own page. */
export const pageViewTokenCapability = defineCapability({
  id: 'page.view_token',
  title: 'View your own published page',
  description:
    'Makes a fresh copy of one of your published pages from its source, and answers an ' +
    'address that shows it for 30 minutes. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own view of their page; agents never ask for it',
  input: PageIdInputSchema,
  output: PageViewTokenOutputSchema,
  surfaces: {
    http: pageDoor('post', '/api/pages/{pageId}/view-token', {
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY_VIEW,
    }),
  },
  invoke: async (deps, { pageId }, context) => {
    // Only a person's own computer serves page views (the serve route's `isPersonalComputer`
    // guard, read through the role itself: publishing may not import core/server-role).
    if (currentServerRole() !== 'computer') throw pageNotFound();
    const copy = await ownPageCopy(publishingDepsOf(deps), pageId, context);
    const token = pageViewTokenSigner.mint(pageId, copy.digest);
    return { url: `${PAGE_VIEW_PATH_PREFIX}${token}/`, matchesPublished: copy.matchesPublished };
  },
});
