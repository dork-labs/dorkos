/**
 * Adding and removing a package source (DOR-4978, ADR 261123-170830), on the
 * paths, inputs, statuses and refusals their hand routes had.
 *
 * **Only the person** (`http.callerBar: 'package-source'`,
 * `lib/http/package-source-bar.ts`): where this install fetches code from is
 * theirs, so an agent, an approval token and an API key are refused before the
 * input is read, and so is anyone away from this computer. A sign-in on the
 * network is refused on both doors as well: the path is on the central network
 * list, and the capabilities declare no `network` mode. No MCP tool.
 *
 * **Adding waits for "Confirm it's you"** (`http.stepUp`, DOR-4355): a new
 * source is a new place code can come from. Removing one runs at once.
 *
 * @module services/marketplace/doors/marketplace-source-write-capabilities
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { InvalidSourceNameError } from '../sources/marketplace-source-manager.js';
import { fetchNewSourceListing } from '../sources/source-listing.js';
import {
  assertSupportedMarketplaceSourceUrl,
  UnsupportedSourceUrlError,
} from '../sources/source-url-policy.js';
import { MarketplaceSourceSchema } from './marketplace-door-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { marketplaceRefusal } from './marketplace-refusals.js';

/** Why these writes have no permission area: no agent can call them. */
const AREA_NOTE = 'where packages come from is the person’s to choose; agents are refused';

/** Who is refused, before the input is read. */
const REFUSED = {
  403: {
    description:
      '`operator_only` (an agent, or not at this computer) or `person_only` (sign in to the app).',
  },
} as const;

/** How the first fetch of a just-added source's listing went. Mirrors `SourceListingOutcome`. */
const SourceListingOutcomeSchema = z
  .discriminatedUnion('fetched', [
    z.object({ fetched: z.literal(true), packageCount: z.number().int().nonnegative() }),
    z.object({ fetched: z.literal(false), reason: z.string() }),
  ])
  .describe(
    "The first fetch of the new source's listing. `fetched: true` means fetched just now from " +
      'this source, never an older cached copy. `fetched: false` never undoes the add: the ' +
      'source is saved, `reason` says in plain words why the listing is not there yet (including ' +
      'a source added with `enabled: false`, which is not fetched), and a refresh tries again.'
  );

/**
 * What a refused add answers. An address DorkOS will not fetch from is the
 * caller's input: the answer names the forms that work, and the address itself
 * goes to the log.
 */
function addRefused(name: string, err: unknown): CapabilityToolError {
  if (err instanceof InvalidSourceNameError) {
    return marketplaceRefusal('MARKETPLACE_SOURCE_NAME_UNUSABLE');
  }
  if (err instanceof UnsupportedSourceUrlError) {
    logger.warn('[Marketplace] Refused an unsupported source address', { name, url: err.url });
    return marketplaceRefusal('MARKETPLACE_SOURCE_ADDRESS_UNSUPPORTED');
  }
  if (err instanceof Error && err.message.includes('already exists')) {
    return marketplaceRefusal('MARKETPLACE_SOURCE_NAME_TAKEN');
  }
  logger.error('[Marketplace] Failed to add source', err);
  return marketplaceRefusal('MARKETPLACE_SOURCE_NOT_ADDED');
}

/** `marketplace.add_source`: add a package source, once the owner confirms it's them. */
export const marketplaceAddSourceCapability = defineCapability({
  id: 'marketplace.add_source',
  title: 'Add a package source',
  description:
    'Only the person running DorkOS may add a package source, at this computer, and there is no ' +
    'approval that unlocks it. A new source is a new place code can come from, so it waits for ' +
    'the owner to confirm it’s them (`428`). After saving, the server fetches the new ' +
    'source’s listing once, without falling back to a cached copy; a failed fetch is reported ' +
    'in `listing` and never fails the add.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    name: z
      .string()
      .min(1)
      .max(128)
      .describe(
        'Letters, numbers, dots, dashes and underscores, starting with a letter or number. ' +
          'Checked by the server on add; names saved before the check still load.'
      ),
    source: z.string().min(1),
    enabled: z.boolean().optional(),
  }),
  output: MarketplaceSourceSchema.extend({ listing: SourceListingOutcomeSchema }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/sources',
      stability: 'stable',
      precheck: 'marketplace',
      success: 201,
      audience: 'person',
      callerBar: 'package-source',
      packageSourceWrite: 'add',
      stepUp: { kind: 'setting', subject: 'where packages come from' },
    },
  },
  httpErrors: { ...REFUSED, 409: { description: '`conflict`: duplicate source name.' } },
  stepUpHold: {
    action: 'marketplace.source',
    statement: async (deps, input) => {
      const { sourceManager } = marketplaceOf(deps);
      // An address DorkOS will not fetch from, or a name already taken, is refused before
      // anyone is asked to confirm; the add checks both again.
      let taken: boolean;
      try {
        assertSupportedMarketplaceSourceUrl(input.source);
        taken = (await sourceManager.get(input.name)) !== null;
      } catch (err) {
        throw addRefused(input.name, err);
      }
      if (taken) throw marketplaceRefusal('MARKETPLACE_SOURCE_NAME_TAKEN');
      return {
        target: input.name,
        input,
        reason: `Add ${input.name} as a place packages can come from.`,
        notes: [input.source],
      };
    },
  },
  invoke: async (deps, input) => {
    const { sourceManager, fetcher, cache } = marketplaceOf(deps);
    const created = await sourceManager.add(input).catch((err: unknown) => {
      throw addRefused(input.name, err);
    });
    // One best-effort fetch of the new listing, the way refresh fetches it, so the first
    // install does not need a refresh first (DOR-2304). It never throws: a failure is
    // reported in `listing`, and the source stays saved.
    const listing = await fetchNewSourceListing({ fetcher, cache }, created);
    return { ...created, listing };
  },
});

/** `marketplace.remove_source`: remove a package source. */
export const marketplaceRemoveSourceCapability = defineCapability({
  id: 'marketplace.remove_source',
  title: 'Remove a package source',
  description:
    'The name goes in the `name` query parameter, never the path: a name saved by an older ' +
    'DorkOS may hold a `/`, and Remote Access refuses an encoded `/` in a URL path. Only the ' +
    'person running DorkOS may remove a package source, at this computer, and there is no ' +
    'approval that unlocks it. It runs at once. The source’s cached listing is removed with it, ' +
    'so a later source given the same name starts clean. Answers 204, for a name that was never ' +
    'a source too.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  // A name missing or sent twice reads as an empty one, which `invoke` refuses in one sentence:
  // checking an input never throws, because the member gate checks one too.
  input: z.preprocess(
    (raw) => {
      const name = (raw as { name?: unknown } | null | undefined)?.name;
      return { name: typeof name === 'string' ? name : '' };
    },
    z.object({ name: z.string().describe('The source name') })
  ),
  output: z.null(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/marketplace/sources',
      query: ['name'],
      stability: 'stable',
      precheck: 'marketplace',
      success: 204,
      audience: 'person',
      callerBar: 'package-source',
      packageSourceWrite: 'remove',
    },
  },
  httpErrors: REFUSED,
  invoke: async (deps, { name }) => {
    if (name === '') throw marketplaceRefusal('MARKETPLACE_SOURCE_UNNAMED');
    const { sourceManager, cache, updateFlow } = marketplaceOf(deps);
    let existed: boolean;
    try {
      existed = (await sourceManager.get(name)) !== null;
      await sourceManager.remove(name);
    } catch (err) {
      logger.error(`[Marketplace] Failed to remove source ${name}`, err);
      throw marketplaceRefusal('MARKETPLACE_SOURCE_NOT_REMOVED');
    }
    // Removing a name that was never a source changes nothing, and never names a cache
    // folder: the name is the caller's text, so `.` would otherwise be the whole listings
    // folder.
    if (!existed) return null;
    // Its listing goes with it: listings are cached by name, and one left behind would pass
    // for the listing of the next source given that name (DOR-2304). The source is already
    // gone, so a failure here is logged rather than answered: adding a source clears the
    // name again anyway.
    updateFlow.clearMemos();
    try {
      await cache.removeMarketplace(name);
    } catch (err) {
      logger.warn(`[Marketplace] Removed source ${name} but kept its listing`, err);
    }
    return null;
  },
});
