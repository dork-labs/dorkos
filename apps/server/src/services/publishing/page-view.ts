/**
 * A page as the capabilities answer it (spec `publish-and-share` §8.1): the
 * contract's page with its `dork:page:` reference beside its id, and without
 * its link key, which no answer of the app carries (§4.6). The versions carry
 * what the app recorded about the turn that saved each one (§4.2).
 *
 * @module services/publishing/page-view
 */
import type { PublishPage, PublishVersion } from '@dork-labs/cloud-api';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import type {
  PageAttribution,
  PageRow,
  PageVersionSchema,
} from '@dorkos/shared/publishing-schemas';
import type { z } from 'zod';

import type { PageRecord } from './page-records.js';

/**
 * A page's `dork:page:<id>`, or the bare id when it does not fit the grammar.
 *
 * @param pageId - The page's id on DorkOS Publish.
 */
export function pageRef(pageId: string): string {
  return dorkReferenceOrNull('page', pageId) ?? `dork:page:${pageId}`;
}

/**
 * The row the capabilities answer for one page.
 *
 * @param page - The page as DorkOS Publish answered it.
 * @param attribution - Who published it and from where (`page-attribution.ts`).
 */
export function pageRowOf(page: PublishPage, attribution: PageAttribution): PageRow {
  return {
    pageId: page.id,
    ref: pageRef(page.id),
    title: page.title,
    link: page.link,
    waysIn: page.waysIn,
    newestVersion: page.newestVersion,
    pinnedVersion: page.pinnedVersion,
    shownVersion: page.shownVersion,
    shownDigest: page.shownDigest,
    passwordGeneration: page.passwordGeneration,
    createdAt: page.createdAt,
    lastChangedAt: page.lastChangedAt,
    ...attribution,
  };
}

/**
 * One version, with what the app recorded about it.
 *
 * @param version - The version as DorkOS Publish answered it.
 * @param record - The app's half of the page, when it has one.
 */
export function versionOf(
  version: PublishVersion,
  record: PageRecord | undefined
): z.infer<typeof PageVersionSchema> {
  const saved = record?.versions[String(version.version)];
  return {
    ...version,
    savedBy: saved?.savedBy ?? null,
    chat: saved?.chat ?? null,
    readOutsideWords: saved?.readOutsideWords ?? false,
  };
}

/**
 * Whether any version the app recorded for a page was saved by a turn that
 * had read words from outside: what makes a read of it mark the reader (§8.5).
 *
 * @param record - The app's half of the page.
 */
export function holdsOutsideWords(record: PageRecord | undefined): boolean {
  return Object.values(record?.versions ?? {}).some((saved) => saved.readOutsideWords);
}
