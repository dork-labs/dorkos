/**
 * `marketplace.revert_update`: a person's "Undo update" in the app (DOR-4852,
 * Security's DOR-4856 point 7: undo is one click for the owner).
 *
 * It puts back the version a person approved before the last update, from
 * the copy DorkOS kept of it, held to the content hash the installed list
 * showed. The person only, behind the same "Confirm it's you" sheet a
 * person's update runs, because it changes which code runs here. An agent
 * asks with `marketplace_update` and `revert: true`, which raises a card.
 *
 * @module services/marketplace/doors/marketplace-revert-capability
 */
import { z } from 'zod';
import { PackageNameSchema } from '@dorkos/marketplace';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { MarketplaceMcpDeps } from '../../marketplace-mcp/marketplace-mcp-tools.js';
import { BoundaryError, validateBoundary } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import {
  applyApprovedRevert,
  personWhoDecided,
  RevertRefusedError,
} from '../flows/update-installed.js';
import { marketplaceFailure, marketplaceRefusal } from './marketplace-refusals.js';

/** The gate's answer when the earlier version is not the one the list showed. */
const CHANGED = 'changed';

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

/** What the person sends: the installation, and the earlier version as the list showed it. */
const RevertInputSchema = z
  .object({
    name: PackageNameSchema.describe('The package, as the installed list named it.'),
    installPath: z.string().min(1).describe('The installation, as the installed list gave it.'),
    version: z
      .string()
      .regex(/^[\w.+-]{1,128}$/)
      .describe('`undo.version` from the installed list: shown on the sheet, and held to.'),
    contentHash: z
      .string()
      .min(1)
      .describe('`undo.contentHash` from the installed list: the earlier version to put back.'),
    projectPath: z.string().optional().describe('The project whose view the row came from.'),
  })
  .strict();

/** What an undo that landed answers. */
const RevertOutputSchema = z.object({
  packageName: z.string(),
  version: z.string().describe('The version now installed: the earlier one.'),
  warnings: z.array(z.string()),
});

/** `marketplace.revert_update`: put back the version before the last approved update. */
export const marketplaceRevertUpdateCapability = defineCapability({
  id: 'marketplace.revert_update',
  title: 'Undo a package update',
  description:
    'Put back the version a person approved before the last update of one installation, ' +
    'from the copy DorkOS kept. Send `version` and `contentHash` as the installed list’s `undo` gave them. ' +
    'The person only, once they confirm it’s them. An agent asks with `marketplace_update` ' +
    'and `revert: true`. 412 when the earlier version changed since it was listed.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own undo of an update they approved, behind “Confirm it’s you”',
  confirmFirst: {
    bar: 'front-door',
    kind: 'marketplace.install',
    subject: 'which code runs here',
    sheet: (_deps, input) => ({
      target: input.name,
      reason: `Put ${input.name} back to ${input.version}, which can run other code here.`,
      bound: input,
    }),
  },
  input: RevertInputSchema,
  output: RevertOutputSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/reversal',
      success: 200,
      audience: 'person',
    },
  },
  httpErrors: {
    409: { description: '`conflict`: there is no earlier version DorkOS can put back.' },
    412: { description: '`precondition_failed`: the earlier version changed since it was listed.' },
  },
  invoke: async (deps, { name, installPath, version, contentHash, projectPath }) => {
    const market = marketplaceOf(deps);
    try {
      const project = await confinedProject(projectPath);
      const outcome = await applyApprovedRevert<typeof CHANGED>(
        market,
        {
          projectPath: project,
          callerProjectPath: projectPath,
          installPath,
          name,
          // The person's own undo, confirmed as them: their yes, as on a card.
          approvedBy: () => personWhoDecided(),
        },
        // The person confirmed the version the list showed; any other is refused.
        async ([update]) =>
          update?.contentHash === contentHash && update.latestVersion === version
            ? undefined
            : CHANGED,
        async (landed) => {
          for (const update of landed) {
            await market.consent.settle(
              {
                installPath: update.installPath,
                type: update.type,
                global: update.scope === 'global',
              },
              { disclosed: update.disclosed, contentHash: update.contentHash }
            );
          }
        }
      );
      if ('refused' in outcome) throw marketplaceRefusal('MARKETPLACE_UNDO_CHANGED');
      const { result } = outcome;
      if (!result.ok) {
        logger.warn(`[Marketplace] Undo of ${name} did not land`, { warnings: result.warnings });
        throw marketplaceRefusal('MARKETPLACE_UNDO_FAILED');
      }
      return {
        packageName: result.packageName,
        version: result.version,
        warnings: result.warnings,
      };
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      if (err instanceof RevertRefusedError) {
        logger.info(`[Marketplace] Undo of ${name} refused`, { reason: err.reason });
        throw marketplaceRefusal('MARKETPLACE_UNDO_REFUSED');
      }
      const refusal = marketplaceFailure(err);
      // Logged as an error only when it is DorkOS's own fault, or the remote's.
      const { code } = refusal.payload as { code: string };
      if (code === 'MARKETPLACE_INTERNAL_ERROR' || code === 'MARKETPLACE_UPSTREAM_UNAVAILABLE') {
        logger.error(`[Marketplace] Failed to undo the update of ${name}`, err);
      }
      throw refusal;
    }
  },
});

/**
 * The project a row came from, at the canonical path the boundary resolved,
 * or none. A folder outside the boundary is refused.
 *
 * @param projectPath - The body's `projectPath`.
 */
async function confinedProject(projectPath: string | undefined): Promise<string | undefined> {
  if (!projectPath) return undefined;
  try {
    return await validateBoundary(projectPath);
  } catch (err) {
    if (err instanceof BoundaryError) throw marketplaceRefusal('MARKETPLACE_PROJECT_PATH_OUTSIDE');
    throw err;
  }
}
