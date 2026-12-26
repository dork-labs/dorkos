/**
 * `marketplace.create_source_refresh`: "Check now" on one package source
 * (DOR-4978, ADR 261123-170830), on the path, body, statuses and refusals its
 * hand route had. The capability id is the hand route's operation id, so the
 * app and the CLI call it as before.
 *
 * It re-reads a source a person already added and adds none, so any caller the
 * session gate let in may call it, as on the hand route: `dorkos marketplace
 * refresh` calls it from an agent's shell too. A sign-in on the network is
 * refused before routing (the central network list), as it was. While the
 * marketplace is off it answers that first, on both doors
 * (`http.precheck: 'marketplace'`).
 *
 * @module services/marketplace/doors/marketplace-source-refresh-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { refreshSourceListing } from '../sources/source-listing.js';
import { marketplaceRefusal } from './marketplace-refusals.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';

/**
 * A documentation mirror of `@dorkos/marketplace`'s `MarketplaceJsonSchema`:
 * only the fields callers read, with every other field kept (`catchall`).
 */
const MarketplaceJsonDocSchema = z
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

/** What a refresh answers. */
const RefreshedSourceSchema = z.object({
  marketplace: MarketplaceJsonDocSchema,
  fetchedAt: z.string().describe('When this copy of the listing was fetched'),
  stale: z.boolean().describe('True when the source could not be reached'),
  reason: z
    .string()
    .optional()
    .describe('Why the source could not be reached; present only when `stale`'),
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
  areaNote:
    'it re-reads a source a person already added; it adds none and changes nothing that runs',
  input: z.object({ name: z.string().min(1).describe('The source name') }).strict(),
  output: RefreshedSourceSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/sources/refreshes',
      stability: 'stable',
      precheck: 'marketplace',
    },
  },
  // The 502 (`upstream_unavailable`) is said in the description: the declared list has no 502.
  httpErrors: { 404: { description: '`not_found`: source not found' } },
  invoke: async (deps, { name }) => {
    const { sourceManager, fetcher, cache, updateFlow } = marketplaceOf(deps);
    try {
      const source = await sourceManager.get(name);
      if (!source) throw marketplaceRefusal('MARKETPLACE_SOURCE_NOT_FOUND');
      // "Check now": an unreachable source answers with its last copy marked
      // `stale`, never the old copy passed off as new (DOR-2304).
      const refreshed = await refreshSourceListing({ fetcher, cache }, source);
      // "I just pushed; check again": the update check shares commit lookups
      // for a minute, and a refresh is how the operator asks it to look now.
      updateFlow.clearMemos();
      // The listing is the source's whole `marketplace.json`, which the shared type
      // narrows to its plugins; the schema documents the fields callers read.
      return refreshed as z.infer<typeof RefreshedSourceSchema>;
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      logger.error(`[Marketplace] Failed to refresh source ${name}`, err);
      throw marketplaceRefusal('MARKETPLACE_SOURCE_NOT_REFRESHED');
    }
  },
});
