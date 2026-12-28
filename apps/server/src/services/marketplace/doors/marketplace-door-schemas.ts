/**
 * What the marketplace's reads on `/api/marketplace/*` answer (DOR-4978): the
 * output schemas their capabilities declare, and the ones the hand routes
 * still documented in `openapi-registry.ts` share.
 *
 * `@dorkos/shared/marketplace-schemas` is interfaces-only by design, so each
 * schema here mirrors its interface for the document. Nothing parses a
 * response with them.
 *
 * @module services/marketplace/doors/marketplace-door-schemas
 */
import { z } from 'zod';
import { PackageTypeSchema } from '@dorkos/marketplace';

import { DisclosedEffectsSchema } from '../preview/disclosed-effects.js';

/** One configured marketplace source. */
export const MarketplaceSourceSchema = z.object({
  name: z.string(),
  source: z.string(),
  enabled: z.boolean(),
  addedAt: z.string(),
});

/**
 * How the most recent fetch of a source's listing went (DOR-2324). Mirrors
 * `SourceLastFetch`.
 */
export const SourceLastFetchSchema = z
  .discriminatedUnion('state', [
    z.object({ state: z.literal('never') }),
    z.object({
      state: z.literal('fetched'),
      checkedAt: z.string(),
      packageCount: z.number().int().nonnegative(),
    }),
    z.object({ state: z.literal('failed'), checkedAt: z.string(), reason: z.string() }),
    z.object({
      state: z.literal('stale'),
      checkedAt: z.string(),
      reason: z.string(),
      copyFetchedAt: z.string(),
      packageCount: z.number().int().nonnegative(),
    }),
  ])
  .describe(
    'How the most recent attempt to fetch the listing went, from adding, refreshing, browsing ' +
      'or an update check. `stale`: it failed and an older copy, fetched at `copyFetchedAt`, ' +
      'is still listed. `failed`: it failed with no copy. Kept by the server, so it survives ' +
      'a reload.'
  );

/** Where an installation sits. */
const PackageScopeSchema = z.enum(['global', 'agent-local', 'override']);

/**
 * One installation, as `GET /api/marketplace/installed` lists it. One entry PER
 * INSTALLATION: a package installed globally and on two agents yields three,
 * each with its scope and, for an agent's, the agent. No `provides`: only the
 * single-package read counts those.
 */
export const InstalledPackageSchema = z.object({
  name: z.string(),
  version: z.string(),
  type: PackageTypeSchema,
  installPath: z.string(),
  installedFrom: z.string().optional(),
  installedAt: z.string().optional(),
  scope: PackageScopeSchema.optional(),
  agentPath: z.string().optional(),
  agentId: z.string().optional(),
  agentName: z.string().optional(),
  linked: z
    .literal(true)
    .optional()
    .describe(
      "Present only when the install folder is a symbolic link to a developer's working copy, which is never updated in place."
    ),
  heldBack: z
    .object({
      reason: z.enum(['unasked', 'refused', 'unrecorded', 'unreadable', 'unreadable-config']),
      note: z.string(),
      reviewable: z.boolean(),
      linkedPath: z.string().optional(),
    })
    .optional()
    .describe(
      'Present only on a global installation held back from every session until a person approves the install that put it there (DOR-2306). `linkedPath` marks a linked install, whose approval covers whatever is in that folder; an agent reads it without the folder.'
    ),
  devLink: z
    .object({
      path: z
        .string()
        .optional()
        .describe('The working folder it runs from. An agent reads it without this.'),
      state: z.enum(['active', 'folder-missing', 'link-missing', 'link-replaced']),
      parked: z.boolean(),
    })
    .optional()
    .describe('Present only on an installation a dev link replaces.'),
  undo: z
    .object({ version: z.string(), contentHash: z.string() })
    .optional()
    .describe(
      'Present only when DorkOS kept the version a person approved before the last update (DOR-4852). A person undoes it with `POST /api/marketplace/packages/{name}/reversal`; an agent asks with `marketplace_update` and `revert: true`.'
    ),
  integrity: z
    .union([
      z.object({
        status: z.literal('clean'),
        customized: z.array(z.string()),
        truncated: z.literal(true).optional(),
      }),
      z.object({
        status: z.literal('modified'),
        changed: z.array(z.string()),
        missing: z.array(z.string()),
        added: z.array(z.string()),
        customized: z.array(z.string()),
        truncated: z.literal(true).optional(),
      }),
      z.object({
        status: z.literal('unknown'),
        reason: z.enum(['no-record', 'unreadable-record', 'linked']),
      }),
    ])
    .optional()
    .describe(
      'Present only with verify=true: whether the installed files still match what was installed (DOR-2197).'
    ),
});

/** One installation as `GET /api/marketplace/installed/{name}` answers it: with what it provides. */
export const InstalledPackageDetailSchema = InstalledPackageSchema.extend({
  provides: z
    .object({
      commands: z.number().int().nonnegative(),
      skills: z.number().int().nonnegative(),
      hooks: z.boolean(),
    })
    .optional(),
  dependencyWarnings: z.array(z.string()).optional(),
});

/** The package cache's counts and size, and whether its cleanup is paused. */
export const MarketplaceCacheStatusSchema = z.object({
  marketplaces: z.number().int().nonnegative(),
  packages: z.number().int().nonnegative(),
  totalSizeBytes: z.number().int().nonnegative(),
  cleanup: z
    .object({
      paused: z.boolean(),
      reason: z.string().nullable(),
      since: z.string().nullable(),
    })
    .describe(
      'Automatic cleanup of cached packages. Paused while the server cannot read every install, in which case nothing is removed; `reason` says what it could not read.'
    ),
});

/** One package a marketplace lists, tagged with the marketplace. Mirrors `AggregatedPackage`. */
export const AggregatedPackageSchema = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  source: z.string(),
  description: z.string().optional(),
  version: z.string().optional(),
  author: z.string().optional(),
  homepage: z.string().optional(),
  repository: z.string().optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  type: PackageTypeSchema.optional(),
  adapterType: z.string().optional(),
  category: z.string().optional(),
  categories: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  icon: z.string().optional(),
  featured: z.boolean().optional(),
  installCount: z.number().optional(),
  updatedAt: z.string().optional(),
  marketplace: z.string(),
});

/** A package's manifest, the fields the API shows. Mirrors `MarketplacePackageManifest`. */
const MarketplacePackageManifestSchema = z.object({
  schemaVersion: z.number(),
  name: z.string(),
  version: z.string(),
  type: PackageTypeSchema,
  description: z.string().optional(),
});

/** What an install did. Mirrors `InstallResult`. */
export const InstallResultSchema = z.object({
  ok: z.boolean(),
  packageName: z.string(),
  version: z.string(),
  type: PackageTypeSchema,
  installPath: z.string(),
  manifest: MarketplacePackageManifestSchema,
  warnings: z.array(z.string()),
  dependencyWarnings: z.array(z.string()).optional(),
});

/** One package's advisory update check. Mirrors `UpdateCheckResult`. */
const UpdateCheckResultSchema = z.object({
  packageName: z.string(),
  installedVersion: z.string(),
  latestVersion: z.string(),
  hasUpdate: z.boolean(),
  marketplace: z.string(),
  status: z.enum(['current', 'update-available', 'unknown']),
  installedVersionSource: z.enum(['package', 'index', 'commit']).optional(),
  latestVersionSource: z.enum(['package', 'index', 'commit']).optional(),
  note: z.string().optional(),
  needsDorkosVersion: z.string().optional(),
  securityFixes: z
    .array(z.object({ version: z.string(), summary: z.string().optional() }))
    .optional(),
});

/** One npm library a package downloads, as its package.json declares it (DOR-2393). */
export const NpmLibrarySchema = z.object({
  name: z.string(),
  range: z.string(),
  optional: z.boolean().optional(),
  locked: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The exact version the package's own npm lockfile pins; null when nothing pins it; absent when unknown (DOR-2394)."
    ),
});

/**
 * One installation's check, its identity in the installed list's own field
 * names, and after an apply, its outcome. Mirrors `InstallationUpdateCheck`.
 */
const InstallationUpdateCheckSchema = UpdateCheckResultSchema.extend({
  installPath: z.string(),
  type: PackageTypeSchema,
  scope: PackageScopeSchema,
  agentPath: z.string().optional(),
  agentId: z.string().optional(),
  agentName: z.string().optional(),
  linked: z
    .literal(true)
    .optional()
    .describe(
      "Present only for an install linked to a developer's working copy: always unknown, never reinstalled."
    ),
  applied: InstallResultSchema.optional(),
  applyError: z.string().optional(),
  disclosed: DisclosedEffectsSchema.nullable()
    .optional()
    .describe(
      'On every update-available check: what the new version runs on its own. An apply sends it back untouched.'
    ),
  contentHash: z
    .string()
    .optional()
    .describe("The new version's staged files, hashed. An apply sends it back untouched."),
  installedDisclosed: DisclosedEffectsSchema.nullable()
    .optional()
    .describe('What the installed version runs now; null when it could not be read.'),
  npmDependencies: z
    .array(NpmLibrarySchema)
    .optional()
    .describe(
      'On every update-available check: the npm libraries the new version downloads. Shown, not sent back: the content hash binds them.'
    ),
  installedNpmDependencies: z
    .array(NpmLibrarySchema)
    .optional()
    .describe(
      "The npm libraries the installed copy declares now. Set only when the install's integrity vouches for its package.json; absent means every library is new."
    ),
  npmResolutionChanged: z
    .boolean()
    .optional()
    .describe(
      'On every update-available check: whether the new version changes which exact library versions npm fetches for the same names and ranges (a lockfile, shrinkwrap, overrides or a shipped node_modules), compared with what the install recorded when it arrived. True when nothing was recorded or the install did not check clean. Shown, not sent back: the content hash binds them.'
    ),
  appsLeftOut: z
    .object({
      version: z.string(),
      sharedVersion: z.string().nullable(),
      description: z.string(),
    })
    .optional()
    .describe(
      "Set when the new version leaves its apps out of this project because they are installed for all agents: this project's version, the version installed for all agents (null when none), and one sentence to show."
    ),
});

/** One check per installation in view. Mirrors `InstallationUpdatesResult`. */
export const InstallationUpdatesResultSchema = z.object({
  checks: z.array(InstallationUpdateCheckSchema),
});

/** What an answer that waits for a person's approval card says. */
export const waitingCard = {
  status: z.literal('requires_confirmation'),
  confirmationToken: z.string().describe('Send it back with the same call once a person approved.'),
  approvalId: z
    .string()
    .describe('The waiting card, which the agent may withdraw once it no longer needs it.'),
  message: z.string(),
};

/** An update that waits for a person to approve its card; nothing was reinstalled. */
export const UpdateCardSchema = z.object({ ...waitingCard, updates: z.array(z.unknown()) });

/** What removing a package did. Mirrors `UninstallResult`. */
export const UninstallResultSchema = z.object({
  ok: z.boolean(),
  packageName: z.string(),
  removedFiles: z.number().int().nonnegative(),
  preservedData: z.array(z.string()),
  unproven: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
});

/** A global package held back from every session, and why. Mirrors `HeldBackPackage`. */
export const HeldBackPackageSchema = z.object({
  name: z.string(),
  reason: z.enum(['unasked', 'refused', 'unrecorded', 'unreadable', 'unreadable-config']),
  note: z.string(),
  reviewable: z.boolean(),
  linkedPath: z.string().optional().describe('A linked install’s folder; never sent to an agent.'),
  version: z.string().optional(),
  source: z.string().optional(),
  changedSinceApproval: z.boolean(),
  effects: DisclosedEffectsSchema.optional(),
  bindsTo: z.string().optional(),
});

/** One dev link and whether it is in force. Mirrors `DevLinkStatus`. */
export const DevLinkStatusSchema = z.object({
  name: z.string(),
  type: z.enum(['plugin', 'skill-pack']),
  scope: z.enum(['global', 'project']),
  projectPath: z.string().optional(),
  path: z.string().describe('The real path of the folder the package runs from.'),
  state: z.enum(['active', 'folder-missing', 'link-missing', 'link-replaced']),
  parked: z
    .object({ version: z.string().optional() })
    .nullable()
    .describe('The installed copy set aside for the link, or null.'),
  linkedAt: z.string(),
  lastReloadAt: z.string().optional(),
});

/** One package's update check, for the installation its name means in scope. Mirrors `UpdateResult`. */
export const UpdateCheckResultsSchema = z.object({
  checks: z.array(UpdateCheckResultSchema),
});

/** What linking a folder would do. Mirrors `DevLinkPreviewResponse`. */
export const DevLinkPreviewResponseSchema = z.object({
  name: z.string(),
  type: z.enum(['plugin', 'skill-pack']),
  version: z.string().optional(),
  path: z.string(),
  scope: z.enum(['global', 'project']),
  slot: z.string(),
  replaces: z.object({ version: z.string() }).nullable(),
  effects: DisclosedEffectsSchema.nullable(),
  extensions: z.array(z.string()),
  change: z
    .string()
    .describe(
      'The approval text for this folder as it reads now. Send it back as ' +
        '`expectedChange` when linking, so a folder that changed meanwhile is refused.'
    ),
});
