/**
 * `marketplace_search` MCP tool handler.
 *
 * Aggregates `marketplace.json` entries across every configured marketplace
 * source, merged with each source's `dorkos.json` sidecar (where a package's
 * `type`, `categories` and `featured` flag live), and applies filters (type,
 * category, tags, free-text query) before returning a JSON-encoded result
 * list. A source whose sidecar cannot be read (offline: the sidecar has no
 * cache) is searched on its `marketplace.json` alone, as the package listing
 * does. Used by the external `/mcp` server so
 * client agents (Claude Code, Cursor, etc.) can discover installable
 * DorkOS packages.
 *
 * The handler is constructed via {@link createSearchHandler} so the
 * `MarketplaceMcpDeps` bundle can be injected once at server startup. Tool
 * registration is generated from the marketplace capability set by the Capability
 * Registry projection — this module never imports `McpServer`.
 *
 * @module services/marketplace-mcp/tool-search
 */
import { z } from 'zod';
import {
  mergeMarketplace,
  primaryCategory,
  type DorkosSidecar,
  type MergedMarketplaceEntry,
} from '@dorkos/marketplace';

import type { MarketplaceSource } from '../marketplace/types.js';
import type { MarketplaceMcpDeps } from './marketplace-mcp-tools.js';

/**
 * Zod field map for the `marketplace_search` tool. Passed directly to
 * `server.tool(...)` as the input schema descriptor — `McpServer` wraps it in
 * a `z.object(...)` internally, so we expose both the raw shape and the
 * compiled schema for callers that need either form.
 */
export const SearchInputSchema = {
  query: z.string().optional().describe('Free-text search across name/description/tags'),
  type: z.enum(['agent', 'plugin', 'skill-pack', 'adapter']).optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  marketplace: z.string().optional().describe('Restrict to a specific marketplace source'),
  limit: z.number().int().min(1).max(100).default(20),
};

/**
 * Compiled Zod object schema for parsing `marketplace_search` input. Useful
 * for tests and callers that want to validate input before invoking the
 * handler directly.
 */
export const SearchInputZodSchema = z.object(SearchInputSchema);

/** Validated input for the `marketplace_search` tool. */
export type SearchInput = z.infer<typeof SearchInputZodSchema>;

/**
 * Internal shape used while aggregating entries from multiple sources: the
 * merged entry plus the sidecar-or-inline fields the filters and the result
 * read, resolved once.
 */
type EntryWithMarketplace = MergedMarketplaceEntry & {
  marketplace: string;
  /** Sidecar type, else an inline `type`, else `'plugin'`. */
  resolvedType: string;
  /** Every category the package belongs to, primary first. */
  resolvedCategories: string[];
  /** Sidecar featured flag, else an inline `featured`. */
  resolvedFeatured: boolean | undefined;
};

/**
 * Build the `marketplace_search` MCP tool handler bound to a dependency
 * bundle.
 *
 * Filter ordering — applied in this exact sequence so each pass narrows the
 * working set before the next runs:
 *
 *   1. `type` (sidecar, then inline, then `'plugin'`)
 *   2. `category` (case-insensitive; any of the sidecar `categories`, an
 *      inline `categories` list, or the legacy singular `category`)
 *   3. `tags` (any-of match)
 *   4. `query` (case-insensitive substring across name, description, tags)
 *
 * Disabled marketplaces are skipped unless an explicit `marketplace` arg
 * names one. A failure to fetch any single marketplace is logged and the
 * search continues with the rest — fetch errors never propagate to callers.
 *
 * @param deps - Marketplace dependency bundle constructed at server startup.
 */
export function createSearchHandler(
  deps: MarketplaceMcpDeps
): (args: SearchInput) => Promise<{ content: { type: 'text'; text: string }[] }> {
  return async (args: SearchInput) => {
    const aggregated = await collectEntries(deps, args.marketplace);
    const filtered = applyFilters(aggregated, args);

    const payload = {
      results: filtered.slice(0, args.limit).map((r) => ({
        name: r.name,
        type: r.resolvedType,
        description: r.description,
        category: r.resolvedCategories[0],
        categories: r.resolvedCategories.length > 0 ? r.resolvedCategories : undefined,
        tags: r.tags,
        marketplace: r.marketplace,
        featured: r.resolvedFeatured,
      })),
      total: filtered.length,
    };

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(payload, null, 2),
        },
      ],
    };
  };
}

/**
 * Walk every relevant marketplace source and collect its `marketplace.json`
 * entries merged with its `dorkos.json` sidecar, tagging each entry with the
 * source name it came from. Failures to fetch a single source's
 * `marketplace.json` are logged via `deps.logger.warn` and skipped; a sidecar
 * that cannot be read counts as absent, as it does in the package listing.
 */
async function collectEntries(
  deps: MarketplaceMcpDeps,
  explicitMarketplace: string | undefined
): Promise<EntryWithMarketplace[]> {
  const allSources = await deps.sourceManager.list();
  const candidates = explicitMarketplace
    ? allSources.filter((s) => s.name === explicitMarketplace)
    : allSources.filter((s) => s.enabled);

  const aggregated: EntryWithMarketplace[] = [];
  for (const source of candidates) {
    try {
      const [json, sidecar] = await Promise.all([
        deps.fetcher.fetchMarketplaceJson(source),
        fetchSidecar(deps, source),
      ]);
      for (const entry of mergeMarketplace(json, sidecar).entries) {
        aggregated.push(resolveEntry(entry, source.name));
      }
    } catch (err) {
      deps.logger.warn('[marketplace_search] failed to fetch marketplace.json', {
        marketplace: source.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return aggregated;
}

/**
 * Read a source's sidecar. The real fetcher already answers `null` for any
 * failure; the catch keeps a fetcher that throws from dropping the whole
 * source, since its `marketplace.json` is still searchable without it.
 */
async function fetchSidecar(
  deps: MarketplaceMcpDeps,
  source: MarketplaceSource
): Promise<DorkosSidecar | null> {
  try {
    return await deps.fetcher.fetchDorkosSidecar(source);
  } catch (err) {
    deps.logger.debug('[marketplace_search] dorkos.json unreadable, searching without it', {
      marketplace: source.name,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Resolve the fields search reads from a merged entry. The sidecar wins, the
 * way the package listing reads it; inline values (a passthrough key in a
 * non-strict `marketplace.json`) are the fallback, and the legacy singular
 * `category` is folded in so packages that predate `categories[]` still match.
 */
function resolveEntry(entry: MergedMarketplaceEntry, marketplace: string): EntryWithMarketplace {
  const inline = entry as MergedMarketplaceEntry & {
    type?: unknown;
    categories?: unknown;
    featured?: unknown;
  };
  const inlineCategories = Array.isArray(inline.categories)
    ? inline.categories.filter((c): c is string => typeof c === 'string')
    : undefined;
  const list = entry.dorkos?.categories ?? inlineCategories;
  const primary = primaryCategory(list, entry.category);
  const resolvedCategories = [
    ...new Set([
      ...(primary ? [primary] : []),
      ...(list ?? []),
      ...(entry.category ? [entry.category] : []),
    ]),
  ];
  return {
    ...entry,
    marketplace,
    resolvedType:
      entry.dorkos?.type ?? (typeof inline.type === 'string' ? inline.type : undefined) ?? 'plugin',
    resolvedCategories,
    resolvedFeatured:
      entry.dorkos?.featured ??
      (typeof inline.featured === 'boolean' ? inline.featured : undefined),
  };
}

/**
 * Apply the four filter passes (type → category → tags → query) in order.
 * Pure function — does not touch I/O — so it stays trivially testable.
 */
function applyFilters(entries: EntryWithMarketplace[], args: SearchInput): EntryWithMarketplace[] {
  let results = entries;

  if (args.type) {
    const wantedType = args.type;
    results = results.filter((r) => r.resolvedType === wantedType);
  }

  if (args.category) {
    const wantedCategory = args.category.toLowerCase();
    results = results.filter((r) =>
      r.resolvedCategories.some((c) => c.toLowerCase() === wantedCategory)
    );
  }

  if (args.tags?.length) {
    const wantedTags = args.tags;
    results = results.filter((r) => wantedTags.some((t) => r.tags?.includes(t)));
  }

  if (args.query) {
    const q = args.query.toLowerCase();
    results = results.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.description ?? '').toLowerCase().includes(q) ||
        (r.tags ?? []).some((t) => t.toLowerCase().includes(q))
    );
  }

  return results;
}
