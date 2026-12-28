/**
 * The marketplace's bookkeeping doors on `/api/marketplace/*` as capabilities
 * the mount serves (DOR-4978, ADR 261123-170830): clearing and pruning the
 * package cache, raising a held-back package's card again, checking the
 * files of a package an older DorkOS installed, checking a source now, reading one
 * package, and the two checks in `marketplace-check-capabilities.ts`. The same paths,
 * bodies, statuses and refusals the hand routes had.
 *
 * The writes that change where code comes from or what runs are the person's
 * alone and have their own files (`marketplace-source-write-capabilities.ts`,
 * `marketplace-person-write-capabilities.ts`, `marketplace-revert-capability.ts`).
 * None of the others changes what runs or who may do what, so any caller the session
 * gate let in may call them, as on the hand routes: the CLI an agent runs
 * (`dorkos cache prune`, `dorkos marketplace check-files`) calls them too. A
 * sign-in on the network may as well (`handler-rules`, with no rule of
 * its own, `http/hand-routes/network-reach.baseline.json`). Raising a card only
 * asks a person, who decides. No MCP surface.
 *
 * Previewing a package stays by hand: a request with no body is refused there,
 * and the mount reads no body as `{}`, which would run it.
 *
 * @module services/marketplace/doors/marketplace-door-capabilities
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { RetentionStoppedError } from '../cache/package-cache-retention.js';
import { UnreadableInstallsError } from '../cache/recorded-installs.js';
import {
  HeldBackReviewError,
  reviewHeldBackPackage,
} from '../consent/ask-withheld-global-plugins.js';
import { PackageNotInstalledError } from '../flows/uninstall/support.js';
import { describeStrictRebuild, rebuildRecordStrict } from '../lib/integrity/strict-record.js';
import { locateInstallRoot } from '../lib/locate-install.js';
import { assertPackageName } from '../lib/package-paths.js';
import { confinedProject } from './marketplace-confined-project.js';
import {
  marketplaceDecideHeldBackCapability,
  marketplaceDeleteDevLinkCapability,
  marketplaceKeepFilesCapability,
} from './marketplace-person-write-capabilities.js';
import { marketplaceApplyUpdatesCapability } from './marketplace-apply-updates-capability.js';
import { marketplaceCreateDevLinkCapability } from './marketplace-create-dev-link-capability.js';
import { marketplaceInstallPackageCapability } from './marketplace-install-capability.js';
import { marketplaceUninstallPackageCapability } from './marketplace-uninstall-capability.js';
import { marketplaceFailure, marketplaceRefusal } from './marketplace-refusals.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { skipSecurityUpdate } from '../update-notices/update-notices.js';
import { marketplaceReadPackageCapability } from './marketplace-package-capability.js';
import { marketplaceRevertUpdateCapability } from './marketplace-revert-capability.js';
import { marketplaceSourceRefreshCapability } from './marketplace-source-refresh-capability.js';
import {
  marketplaceAddSourceCapability,
  marketplaceRemoveSourceCapability,
} from './marketplace-source-write-capabilities.js';
import { MARKETPLACE_CHECK_CAPABILITIES } from './marketplace-check-capabilities.js';

/** One cached package a prune removed. */
const PrunedCachedPackageSchema = z.object({
  packageName: z.string(),
  commitSha: z.string(),
  path: z.string(),
  lastUsedAt: z.string(),
});

/** What `POST /api/marketplace/packages/{name}/check-files` answers. */
const CheckFilesResultSchema = z.object({
  outcome: z.enum(['rebuilt', 'sorted', 'not-needed', 'no-source', 'fetch-failed', 'mismatch']),
  message: z.string(),
});

/** Why these doors have no permission area. */
const BOOKKEEPING_NOTE =
  'DorkOS’s own bookkeeping of what it downloaded and installed; it changes nothing that runs';

/** `marketplace.clear_cache`: wipe the marketplace cache. */
const marketplaceClearCacheCapability = defineCapability({
  id: 'marketplace.clear_cache',
  title: 'Clear the package cache',
  description:
    'Remove every listing and package the marketplace cache holds. The next browse or install ' +
    'fetches them again. Answers 204.',
  tier: 'act',
  area: null,
  areaNote: BOOKKEEPING_NOTE,
  input: z.object({}),
  output: z.null(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/marketplace/cache',
      precheck: 'marketplace',
      success: 204,
    },
  },
  network: 'handler-rules',
  invoke: async (deps) => {
    const { cache } = marketplaceOf(deps);
    try {
      await cache.clear();
      return null;
    } catch (err) {
      logger.error('[Marketplace] Failed to clear cache', err);
      throw marketplaceRefusal('MARKETPLACE_CACHE_NOT_CLEARED');
    }
  },
});

/** `marketplace.prune_cache`: remove cached packages no install needs. */
const marketplacePruneCacheCapability = defineCapability({
  id: 'marketplace.prune_cache',
  title: 'Clean up the package cache',
  description:
    'Runs the same sweep the server runs after every fetch and at startup. Keeps every tree an ' +
    'installation records, the most recently used tree of each installed package, and anything ' +
    'used in the last 15 minutes. Takes no options. When some installs can’t be read, ' +
    'nothing is removed (503).',
  tier: 'act',
  area: null,
  areaNote: BOOKKEEPING_NOTE,
  // Strict, so the retired `keepLastN` is refused rather than silently ignored.
  input: z.object({}).strict(),
  output: z.object({
    removed: z.array(PrunedCachedPackageSchema),
    freedBytes: z.number().int().nonnegative(),
  }),
  surfaces: {
    http: { method: 'post', path: '/api/marketplace/cache/prune', precheck: 'marketplace' },
  },
  network: 'handler-rules',
  invoke: async (deps) => {
    const { cacheRetention } = marketplaceOf(deps);
    try {
      if (!cacheRetention) throw new Error('The cache cleanup is not wired.');
      const { removed, freedBytes } = await cacheRetention.sweep();
      return {
        removed: removed.map((pkg) => ({
          packageName: pkg.packageName,
          commitSha: pkg.commitSha,
          path: pkg.path,
          lastUsedAt: pkg.lastUsedAt.toISOString(),
        })),
        freedBytes,
      };
    } catch (err) {
      if (err instanceof UnreadableInstallsError) {
        // Names the folder only in the log: it spells the operator's home.
        logger.warn('[Marketplace] cache prune stopped: could not read every install', {
          error: err.message,
        });
        throw marketplaceRefusal('MARKETPLACE_CACHE_INSTALLS_UNREADABLE');
      }
      // DorkOS is shutting down: nothing went wrong, so nothing to log as one.
      if (err instanceof RetentionStoppedError)
        throw marketplaceRefusal('MARKETPLACE_CACHE_NOT_PRUNED');
      logger.error('[Marketplace] Failed to prune cache', err);
      throw marketplaceRefusal('MARKETPLACE_CACHE_NOT_PRUNED');
    }
  },
});

/** `marketplace.review_held_back`: raise a held-back package's approval card again. */
const marketplaceReviewHeldBackCapability = defineCapability({
  id: 'marketplace.review_held_back',
  title: 'Ask about a held-back package again',
  description:
    'Raise the approval card for a global package held back from chats, because a person asked. ' +
    'Answers 202 once the card is raised; a person decides on it. 409 when it is not held back, ' +
    'or runs too much to show on a card.',
  tier: 'act',
  area: null,
  areaNote: 'raising a card only asks a person, who decides',
  input: z.object({ name: z.string() }),
  output: z.object({ status: z.literal('asked') }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/held-back/{name}/review',
      precheck: 'marketplace',
      success: 202,
    },
  },
  network: 'handler-rules',
  httpErrors: {
    409: { description: '`conflict`: not held back, or it can’t be shown on a card.' },
  },
  invoke: async (deps, { name }) => {
    const { dorkHome, heldBackCards } = marketplaceOf(deps);
    try {
      if (!heldBackCards) throw new Error('The held-back cards are not wired.');
      await reviewHeldBackPackage({ dorkHome, ...heldBackCards }, name);
      return { status: 'asked' as const };
    } catch (err) {
      if (err instanceof HeldBackReviewError) {
        logger.info(`[Marketplace] No card raised for ${name}`, { error: err.message });
        throw marketplaceRefusal('MARKETPLACE_NOTHING_TO_REVIEW');
      }
      logger.error(`[Marketplace] Failed to raise a card for ${name}`, err);
      throw marketplaceRefusal('MARKETPLACE_CARD_NOT_RAISED');
    }
  },
});

/** `marketplace.check_files`: record the files of a package an older DorkOS installed. */
const marketplaceCheckFilesCapability = defineCapability({
  id: 'marketplace.check_files',
  title: 'Check an installed package’s files',
  description:
    "Give an install made before DorkOS recorded a package's files its installed-files record, " +
    'from the exact commit it was installed at, only when that commit matches the installed ' +
    'files byte for byte. Otherwise nothing is written and the answer says why (DOR-2320). ' +
    'Also sorts the files an update kept unproven. 502 when its git remote can’t be reached.',
  tier: 'act',
  area: null,
  // It writes only a record that must match the live files byte for byte, so it cannot change
  // what runs or claim any file that is not the package's.
  areaNote: BOOKKEEPING_NOTE,
  input: z.object({
    name: z.string(),
    projectPath: z.string().optional(),
    installRoot: z
      .string()
      .optional()
      .describe('One installation the caller already sees; narrows, never widens, the lookup.'),
  }),
  output: CheckFilesResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/check-files',
      precheck: 'marketplace',
    },
  },
  network: 'handler-rules',
  httpErrors: { 404: { description: '`not_found`: the package isn’t installed here.' } },
  invoke: async (deps, { name, projectPath, installRoot }) => {
    const { dorkHome, fetcher } = marketplaceOf(deps);
    try {
      assertPackageName(name);
      const project = await confinedProject(projectPath);
      const root = await locateInstallRoot({
        dorkHome,
        name,
        ...(project !== undefined && { projectPath: project }),
        ...(installRoot !== undefined && { installRoot }),
      });
      if (root === null) throw new PackageNotInstalledError(name);
      // A person's Check files also sorts what an update kept unproven (DOR-2322).
      const result = await rebuildRecordStrict(root, { fetcher, logger }, { sortUnproven: true });
      return { outcome: result.outcome, message: describeStrictRebuild(name, result) };
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      const refusal = marketplaceFailure(err);
      // Logged as the hand route logged a 5xx: DorkOS's own fault, or the remote's.
      const { code } = refusal.payload as { code: string };
      if (code === 'MARKETPLACE_INTERNAL_ERROR' || code === 'MARKETPLACE_UPSTREAM_UNAVAILABLE') {
        logger.error(`[Marketplace] Failed to check the files of ${name}`, err);
      }
      throw refusal;
    }
  },
});

/**
 * `marketplace.skip_security_update`: a person's choice not to install a
 * security fix the background check found (DOR-3069). The person only: an
 * agent, an approval retry and a program are refused before the handler runs.
 */
const marketplaceSkipSecurityUpdateCapability = defineCapability({
  id: 'marketplace.skip_security_update',
  title: 'Skip a security fix',
  description:
    'Stop showing a security fix the background update check found, until a newer security ' +
    'release is on offer. The person only. Send `installPath` and `version` exactly as the ' +
    'notice listed them; a version the last check did not offer is refused.',
  tier: 'act',
  area: null,
  areaNote: "a person's own choice about a fix on offer; it grants nothing and runs no code",
  input: z.object({ installPath: z.string().min(1), version: z.string().min(1) }).strict(),
  output: z.null(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/update-notices/skip',
      precheck: 'marketplace',
      success: 204,
      audience: 'person',
    },
  },
  httpErrors: {
    412: { description: '`precondition_failed`: the last check did not offer that version.' },
  },
  invoke: async (deps, { installPath, version }) => {
    const { dorkHome } = marketplaceOf(deps);
    const outcome = await skipSecurityUpdate({ dorkHome }, installPath, version);
    if ('refused' in outcome) throw marketplaceRefusal('MARKETPLACE_SKIP_NOT_OFFERED');
    return null;
  },
});

/**
 * The marketplace's bookkeeping doors and one package's detail: a third `marketplace` domain beside the
 * reads and the tools, over the same services, which the composition root adds
 * whenever it adds those.
 */
export const marketplaceDoorsDomain: CapabilityDomain = {
  name: 'marketplace',
  assertDeps: marketplaceOf,
  capabilities: [
    marketplaceClearCacheCapability,
    marketplacePruneCacheCapability,
    marketplaceReviewHeldBackCapability,
    marketplaceCheckFilesCapability,
    marketplaceSkipSecurityUpdateCapability,
    marketplaceRevertUpdateCapability,
    marketplaceSourceRefreshCapability,
    marketplaceAddSourceCapability,
    marketplaceRemoveSourceCapability,
    marketplaceDecideHeldBackCapability,
    marketplaceKeepFilesCapability,
    marketplaceDeleteDevLinkCapability,
    marketplaceReadPackageCapability,
    marketplaceInstallPackageCapability,
    marketplaceApplyUpdatesCapability,
    marketplaceCreateDevLinkCapability,
    marketplaceUninstallPackageCapability,
    ...MARKETPLACE_CHECK_CAPABILITIES,
  ],
};
