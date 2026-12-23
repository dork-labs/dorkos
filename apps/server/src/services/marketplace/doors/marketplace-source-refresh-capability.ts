/**
 * "Check now" on one package source, as the capability the mount serves on
 * `POST /api/marketplace/sources/refreshes`, where its hand route was (DOR-4978).
 *
 * The name rides in the body, so a name saved by an older DorkOS that holds a `/` needs no second
 * spelling (DOR-4212). An unreachable source answers its last copy marked `stale`, never the old
 * copy passed off as new (DOR-2304), and the update check forgets its shared commit lookups, so
 * "I just pushed; check again" looks again. It changes what DorkOS knows about a source, never
 * which sources there are, so any caller the session gate lets in may ask, as on the hand route
 * (`dorkos marketplace refresh` calls it). A sign-in on the network never reaches it: the central
 * network list refuses `/api/marketplace/sources` before routing. No MCP surface.
 *
 * Its two refusals are the hand route's own, status, code and sentence
 * (`declarations/own-refusals.ts`).
 *
 * @module services/marketplace/doors/marketplace-source-refresh-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { ownRefusals } from '../../core/capabilities/declarations/own-refusals.js';
import type { MarketplaceMcpDeps } from '../../marketplace-mcp/marketplace-mcp-tools.js';
import { logger } from '../../../lib/logger.js';
import { refreshSourceListing } from '../sources/source-listing.js';

/**
 * The marketplace's services, or a throw when the marketplace did not start.
 *
 * @param deps - The composed dependency bag.
 */
function marketplaceOf(deps: CapabilityDeps): MarketplaceMcpDeps {
  if (!deps.marketplaceDeps || deps.marketplaceDeps.isOff?.()) {
    throw new Error('The marketplace is unavailable.');
  }
  return deps.marketplaceDeps;
}

/**
 * A listing as the API document shows it: `@dorkos/marketplace`'s `MarketplaceJsonSchema`, only
 * the fields the app reads, with every other field passed through.
 */
const ListingSchema = z
  .object({
    name: z.string(),
    plugins: z.array(
      z
        .object({
          name: z.string(),
          source: z.string(),
          description: z.string().optional(),
          version: z.string().optional(),
        })
        .catchall(z.unknown())
    ),
  })
  .catchall(z.unknown());

/** What a refresh answers: the listing, when it was fetched, and whether it is an old copy. */
const RefreshResultSchema = z.object({
  marketplace: ListingSchema,
  fetchedAt: z.string().describe('When this copy of the listing was fetched'),
  stale: z.boolean().describe('True when the source could not be reached'),
  reason: z
    .string()
    .optional()
    .describe('Why the source could not be reached; present only when `stale`'),
});

/** The refresh's own refusals, as its hand route answered them. */
export const SOURCE_REFRESH_REFUSALS = ownRefusals({
  MARKETPLACE_SOURCE_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'There is no package source by that name.',
    when: 'no package source has that name',
  },
  MARKETPLACE_SOURCE_UNREACHABLE: {
    status: 502,
    code: 'upstream_unavailable',
    detail: "Couldn't fetch that source's listing, and none is saved. Try again.",
    when: 'the source could not be fetched and nothing is cached',
  },
});

/** `marketplace.create_source_refresh`: fetch one source's listing now. */
export const marketplaceSourceRefreshCapability = defineCapability({
  id: 'marketplace.create_source_refresh',
  title: 'Check a package source now',
  description:
    'Checks the source now. The name rides in the body, so a name saved by an older DorkOS ' +
    'that holds a `/` needs no special spelling. When the source cannot be reached but a copy ' +
    'is cached, answers 200 with that copy, `stale: true`, the `reason`, and `fetchedAt` set to ' +
    'when the copy was fetched. With nothing cached, answers 502.',
  tier: 'act',
  area: null,
  areaNote: 'DorkOS’s own copy of a source’s listing; it changes nothing that runs',
  input: z.object({ name: z.string().min(1).describe('The source name') }).strict(),
  output: RefreshResultSchema,
  surfaces: { http: { method: 'post', path: '/api/marketplace/sources/refreshes' } },
  httpErrors: SOURCE_REFRESH_REFUSALS.httpErrors,
  invoke: async (deps, { name }) => {
    const { sourceManager, fetcher, cache, updateFlow } = marketplaceOf(deps);
    try {
      const source = await sourceManager.get(name);
      if (!source) throw SOURCE_REFRESH_REFUSALS.refuse('MARKETPLACE_SOURCE_NOT_FOUND');
      const refreshed = await refreshSourceListing({ fetcher, cache }, source);
      // "I just pushed; check again": the update check shares commit lookups for a minute.
      updateFlow.clearMemos();
      // The cache types a listing loosely (`{ plugins: unknown[] }`); the schema documents it.
      return refreshed as z.infer<typeof RefreshResultSchema>;
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      logger.error(`[Marketplace] Failed to refresh source ${name}`, err);
      throw SOURCE_REFRESH_REFUSALS.refuse('MARKETPLACE_SOURCE_UNREACHABLE');
    }
  },
});
