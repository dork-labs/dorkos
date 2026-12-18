/**
 * Failure codes for published pages (spec `publish-and-share` §8.3, §10.3).
 * Each carries extension members its schema in `../publishing-schemas.ts`
 * describes.
 *
 * Part of the failure code list, `PROBLEM_CODE_LIST` in `../problem.ts`.
 * Import codes from `@dorkos/shared/problem`, never from this file.
 *
 * @module shared/problem-codes/publishing
 */
import type { ProblemCodeDefinition } from './definition.js';

/** The codes for published pages. */
export const PUBLISHING_PROBLEM_CODES = [
  /**
   * This install has no working key for DorkOS Publish: none is set, it was
   * refused, it lacks an ability the call needs, or the account has no active
   * plan now. Carries `reason` and, for no key at all, `offer`.
   */
  {
    code: 'publishing_unavailable',
    status: 409,
    title: 'Publishing isn’t set up on this DorkOS.',
  },
  /** The files changed since the list was shown. Carries the new list as `preview`. */
  { code: 'source_changed', status: 412, title: 'Those files changed. Look at the list again.' },
  /** The page changed since it was read. Carries the page as it is now. */
  { code: 'page_changed', status: 412, title: 'This page changed. Read it again.' },
  /** The source can't be a page yet. Carries `reason` and, for one file, `path`. */
  { code: 'not_publishable', status: 422, title: 'This can’t be published as a page.' },
  /** Over a stated limit. Carries `limit` and its `max`. */
  { code: 'publish_limit', status: 422, title: 'This is over a publishing limit.' },
  /** The Published pages experiment is off, so no page shares. Nothing reached DorkOS Publish. */
  { code: 'sharing_off', status: 501, title: 'Sharing pages is off.' },
  /**
   * DorkOS Publish doesn't yet let a page open by its link alone. Nothing
   * changed; a password still shares it.
   */
  { code: 'link_not_available', status: 501, title: 'Sharing by link isn’t available yet.' },
] as const satisfies readonly ProblemCodeDefinition[];
