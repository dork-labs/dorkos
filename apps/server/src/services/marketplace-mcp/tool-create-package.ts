/**
 * Handler factory for the `marketplace_create_package` MCP tool.
 *
 * Scaffolds a new marketplace package on disk under the user's personal
 * marketplace (`${dorkHome}/personal-marketplace/packages/<name>/`) and
 * registers it in the personal `marketplace.json` so that
 * `marketplace_search`, `marketplace_get`, and the rest of the read-side
 * tools pick it up immediately.
 *
 * Like every mutation tool in this directory, the handler routes through the
 * shared {@link ConfirmationProvider} gate before any disk write — creating
 * files on the user's machine is a trust boundary and must be explicitly
 * approved by a person. There is no way to switch that off.
 *
 * The actual `server.tool(...)` registration is performed by the phase-4
 * server-wiring task (#14) which imports this factory alongside its
 * siblings. This file deliberately exports only the handler so parallel
 * Phase 2/3 batches do not need to touch `marketplace-mcp-tools.ts`.
 *
 * @module services/marketplace-mcp/tool-create-package
 */
import path from 'node:path';
import { access, readFile } from 'node:fs/promises';
import { withFileLock } from '@dorkos/shared/atomic-write';
import { z } from 'zod';

import { createPackage } from '@dorkos/marketplace/scaffolder';
import { MarketplaceCategorySchema, type MarketplaceCategory } from '@dorkos/marketplace';

import type { MarketplaceMcpDeps } from './marketplace-mcp-tools.js';
import type { MarketplaceConfirmationContext } from './confirmation-provider.js';
import { WITHDRAW_PENDING_HINT } from '../../lib/approvals/withdraw-hint.js';
import { PERSONAL_MARKETPLACE_NAME } from './personal-marketplace.js';
import { personalMarketplaceRoot } from '../../lib/dork-home.js';
import { toolErrorText } from './tool-errors.js';

/**
 * Zod schema fragment registered as the `marketplace_create_package` tool's
 * input shape. Mirrors the `server.tool(name, description, schema, handler)`
 * convention used elsewhere in the MCP surface — each property is a
 * standalone Zod type rather than a single object schema so the SDK can
 * generate per-argument metadata.
 */
export const CreatePackageInputSchema = {
  name: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/, 'Package name must be kebab-case and start with a lowercase letter')
    .describe('Package name (kebab-case, must start with a letter)'),
  type: z
    .enum(['agent', 'plugin', 'skill-pack', 'adapter'])
    .describe('Package type — determines the starter file layout'),
  description: z
    .string()
    .min(1)
    .max(1024)
    .describe('Human-readable description written into the manifest'),
  author: z.string().optional().describe('Optional author name written into the manifest'),
  // `MarketplaceCategorySchema` itself, so this tool and the manifest schema
  // that ultimately validates the package can never accept different slugs.
  categories: z
    .array(MarketplaceCategorySchema)
    .optional()
    .describe(
      'Controlled marketplace category slugs (e.g. ["dev-tools"]) — the first entry becomes the primary category. Omit to leave the package uncategorized for now.'
    ),
  confirmationToken: z
    .string()
    .optional()
    .describe(
      'Token returned by an earlier call when the request was pending — re-call with this token after the user approves'
    ),
} as const;

/** Strongly-typed input accepted by {@link createCreatePackageHandler}. */
export interface CreatePackageInput {
  name: string;
  type: 'agent' | 'plugin' | 'skill-pack' | 'adapter';
  description: string;
  author?: string;
  categories?: MarketplaceCategory[];
  confirmationToken?: string;
}

/**
 * Render an MCP text content block from a JSON-serializable payload. Return
 * type is inferred so the MCP SDK's `CallToolResult` shape (with its index
 * signature) accepts this directly at the registration site.
 */
function jsonContent(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    ...(isError && { isError: true }),
  };
}

/** Format an unknown error as a structured MCP error content block. */
function errorContent(err: unknown, code: string) {
  return jsonContent(
    {
      status: 'error',
      code,
      error: toolErrorText(err),
    },
    true
  );
}

/**
 * Build the `marketplace_create_package` tool handler bound to the given
 * dependency bundle. The returned async function gates on the confirmation
 * provider, scaffolds the package via `createPackage()`, and appends a
 * matching entry to the personal `marketplace.json`.
 *
 * @param deps - Marketplace MCP dependency bundle.
 * @returns An async MCP handler that accepts a {@link CreatePackageInput} and an
 *   optional caller context.
 */
export function createCreatePackageHandler(deps: MarketplaceMcpDeps) {
  return async (args: CreatePackageInput, context?: MarketplaceConfirmationContext) => {
    // 1. Confirmation gate — fires BEFORE any disk write. This is the trust
    //    boundary: external agents cannot create files on the user's machine
    //    without explicit approval.
    // `type` decides the shape of what lands on disk, so it is bound too; the
    // rest of the args are metadata inside the package the user is creating.
    const confirmationRequest = {
      packageName: args.name,
      marketplace: PERSONAL_MARKETPLACE_NAME,
      operation: 'create-package' as const,
      packageType: args.type,
      ...(context?.requestedBy ? { requestedBy: context.requestedBy } : {}),
      ...(context?.requestedByPath ? { requestedByPath: context.requestedByPath } : {}),
      ...(context?.outsideWords ? { outsideWords: true } : {}),
      ...(context?.markReason ? { markReason: context.markReason } : {}),
    };
    // A person already approved this exact invocation at the capability tier gate;
    // asking again would be a second card for one action.
    const confirmation = context?.preApproved
      ? ({ status: 'approved' } as const)
      : args.confirmationToken
        ? await deps.confirmationProvider.resolveToken(args.confirmationToken, confirmationRequest)
        : await deps.confirmationProvider.requestInstallConfirmation(confirmationRequest);

    if (confirmation.status === 'pending') {
      return jsonContent({
        status: 'requires_confirmation',
        confirmationToken: confirmation.token,
        approvalId: confirmation.approvalId,
        // A `reason` means this card replaced an approval that no longer covered
        // the request; see the same branch in `tool-install.ts`.
        message: `${confirmation.reason ? `${confirmation.reason} ` : ''}User must confirm package creation before files are written. Re-call with the token after approval. ${WITHDRAW_PENDING_HINT}`,
      });
    }

    if (confirmation.status === 'declined') {
      return jsonContent({
        status: 'declined',
        reason: confirmation.reason ?? 'User declined package creation',
      });
    }

    // 2. Scaffold the package directory tree on disk. Any failure here
    //    (directory exists, I/O error, permissions) is reported as
    //    `CREATE_FAILED` so external agents can recover gracefully.
    const packagesDir = path.join(personalMarketplaceRoot(deps.dorkHome), 'packages');
    // Said in words here, because the scaffolder's own refusal names the
    // folder in full, and that is in the data folder (DOR-2137).
    if (
      await access(path.join(packagesDir, args.name)).then(
        () => true,
        () => false
      )
    ) {
      return errorContent(
        `Your personal marketplace already has a package named ${args.name}. Pick another name.`,
        'CREATE_FAILED'
      );
    }
    let result;
    try {
      result = await createPackage({
        parentDir: packagesDir,
        name: args.name,
        type: args.type,
        description: args.description,
        author: args.author,
        categories: args.categories,
      });
    } catch (err) {
      return errorContent(err, 'CREATE_FAILED');
    }

    // 3. Register the new package in personal marketplace.json so search /
    //    list / get pick it up immediately. Failures are non-fatal — the
    //    files are already on disk, we just log a warning so the user-visible
    //    result still reflects the successful scaffold.
    try {
      // Reference the freshly-scaffolded package with a relative-path source
      // (resolved by a local copy, no git clone). A `file://` url source would
      // now be rejected by the marketplace schema, because url sources reach
      // `git clone` at preview time and `file://` is an unsafe transport there.
      const relFromRoot = path
        .relative(personalMarketplaceRoot(deps.dorkHome), result.packagePath)
        .split(path.sep)
        .join('/');
      await registerInPersonalMarketplace(deps.dorkHome, {
        name: args.name,
        description: args.description,
        source: `./${relFromRoot}`,
      });
    } catch (err) {
      deps.logger.warn(
        '[marketplace_create_package] failed to register in personal marketplace.json',
        {
          error: err instanceof Error ? err.message : String(err),
        }
      );
    }

    // 4. Re-read the personal marketplace into the cache install resolves from, so
    //    `marketplace_install` finds the new package at once (DOR-4851). Nothing on the
    //    install path reads a source itself: on a fresh server it refused with "no cached
    //    document", and a cache written earlier did not list the new package. Non-fatal.
    try {
      const personal = (await deps.sourceManager.list()).find(
        (source) => source.name === PERSONAL_MARKETPLACE_NAME
      );
      if (personal) await deps.fetcher.fetchMarketplaceJson(personal);
    } catch (err) {
      deps.logger.warn('[marketplace_create_package] failed to refresh the personal marketplace', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return jsonContent({
      status: 'created',
      packagePath: result.packagePath,
      filesCreated: result.filesWritten,
    });
  };
}

/**
 * Append a new entry to `${dorkHome}/personal-marketplace/marketplace.json`.
 * Idempotent: if `plugins[]` already contains an entry with the same name,
 * the function returns without modifying the file. This guards the
 * personal marketplace from duplicate registrations when an author re-runs
 * the create flow against an existing package.
 *
 * @param dorkHome - Resolved DorkOS data directory.
 * @param entry - Plugin entry to append.
 */
async function registerInPersonalMarketplace(
  dorkHome: string,
  entry: {
    name: string;
    description: string;
    /** A relative-path source string (`./packages/<name>`) or an object source form. */
    source: string | { source: string; url: string };
  }
): Promise<void> {
  const manifestPath = path.join(personalMarketplaceRoot(dorkHome), 'marketplace.json');
  // Read-modify-write over one shared file: the read sits inside the per-path
  // lock and the write rides the lock's atomic writer (DOR-697). Two packages
  // created at once used to each read the same plugin list, and the second
  // plain write dropped the first registration while both reported `created`.
  await withFileLock(manifestPath, async (write) => {
    const raw = await readFile(manifestPath, 'utf-8');
    const json = JSON.parse(raw) as {
      name: string;
      owner?: { name: string };
      metadata?: { description?: string };
      plugins?: { name: string }[];
    };
    const plugins = (json.plugins ?? []) as { name: string }[];
    if (plugins.some((p) => p.name === entry.name)) {
      return;
    }
    plugins.push({
      name: entry.name,
      description: entry.description,
      source: entry.source,
    } as unknown as { name: string });
    json.plugins = plugins;
    // Defensively ensure the personal envelope still has the required
    // CC-superset top-level fields. Older personal marketplaces created before
    // the schema rewrite (Phase 1) may be missing `owner`.
    if (!json.owner) {
      json.owner = { name: 'local' };
    }
    await write(JSON.stringify(json, null, 2) + '\n');
  });
}
