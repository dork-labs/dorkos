/**
 * Two marketplace checks that change nothing, as capabilities the mount serves
 * (DOR-4978, ADR 261123-170830): what linking a folder would do
 * (`marketplace.create_dev_link_preview`) and whether one package has an
 * update (`marketplace.create_update_check`). Each keeps its hand route's path,
 * operation id, body, statuses, sentences and the fields its refusals carried.
 *
 * Neither had a bar or a gate on its hand route, so any caller the session gate
 * let in may call them, as before: `dorkos marketplace link` and `dorkos update`
 * call them from an agent's shell too. A sign-in on the network is refused
 * before routing (the central network list), as it was. An agent on an agent
 * computer is refused both, on their paths and through `/invoke`
 * (`HUB_OWNED_ACTIONS`). While the marketplace
 * is off they answer that first, on both doors (`http.precheck: 'marketplace'`).
 *
 * @module services/marketplace/doors/marketplace-check-capabilities
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { BoundaryError, validateBoundary } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import { DEV_LINK_PATH_MAX, DevLinkError } from '../dev-links/errors.js';
import { scanInstallationRecords } from '../installed-scanner.js';
import {
  installationUpdateName,
  PackageNotInstalledForUpdateError,
  pickInstallation,
} from '../flows/update-selection.js';
import {
  devLinkFailure,
  marketplaceFailure,
  marketplaceRefusal,
  updateNotInstalled,
} from './marketplace-refusals.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import {
  DevLinkPreviewResponseSchema,
  UpdateCheckResultsSchema,
} from './marketplace-door-schemas.js';

/**
 * The project a check names, at the canonical path the boundary resolved, or
 * none. A folder outside the boundary is refused with the field's name.
 *
 * @param projectPath - The body's `projectPath`.
 */
export async function confinedProject(
  projectPath: string | undefined
): Promise<string | undefined> {
  if (!projectPath) return undefined;
  try {
    return await validateBoundary(projectPath);
  } catch (err) {
    if (err instanceof BoundaryError) throw marketplaceRefusal('MARKETPLACE_PROJECT_PATH_OUTSIDE');
    throw err;
  }
}

/** Why these checks have no permission area. */
const CHECK_NOTE = 'a check that changes nothing; agents run the same with `dorkos` commands';

/** The body of a dev link preview, as the hand route read it. */
const DevLinkPreviewInputSchema = z
  .object({
    path: z.string().min(1).max(DEV_LINK_PATH_MAX),
    scope: z.enum(['global', 'project']),
    projectPath: z
      .string()
      .min(1)
      .optional()
      .describe('Required for, and only for, scope project.'),
    replaceInstalled: z
      .boolean()
      .optional()
      .describe('Describe the link as setting an installed copy aside.'),
  })
  .strict()
  .refine((body) => (body.scope === 'project') === (body.projectPath !== undefined), {
    message: 'projectPath is required for, and only for, scope project',
  });

/** `marketplace.create_dev_link_preview`: what linking a folder would do. */
const marketplaceDevLinkPreviewCapability = defineCapability({
  id: 'marketplace.create_dev_link_preview',
  title: 'Preview running a package from a folder',
  description:
    'Read-only. Names the package, the slot the link would take, an installed copy it would ' +
    'set aside, what the folder runs on its own, and the extensions it carries. A folder that ' +
    'cannot be linked answers with the reason.',
  tier: 'act',
  area: null,
  areaNote: CHECK_NOTE,
  input: DevLinkPreviewInputSchema,
  output: DevLinkPreviewResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/dev-links/previews',
      stability: 'stable',
      precheck: 'marketplace',
    },
  },
  httpErrors: {
    403: {
      description:
        '`forbidden` (`detail` says why) or `outside_boundary`: outside the folders DorkOS may use',
    },
    409: { description: '`conflict`: the slot or the name is taken; `detail` says which' },
  },
  invoke: async (deps, body) => {
    const { devLinks } = marketplaceOf(deps);
    if (!devLinks) throw marketplaceRefusal('MARKETPLACE_DEV_LINKS_UNAVAILABLE');
    try {
      const project = await confinedProject(body.projectPath);
      return await devLinks.preview({
        path: body.path,
        scope: body.scope,
        ...(project ? { projectPath: project } : {}),
        ...(body.replaceInstalled ? { replaceInstalled: true } : {}),
      });
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      if (err instanceof DevLinkError) throw devLinkFailure(err);
      logger.error('[Marketplace] Failed to preview the dev link', err);
      throw marketplaceRefusal('MARKETPLACE_DEV_LINK_NOT_PREVIEWED');
    }
  },
});

/** `marketplace.create_update_check`: an advisory update check of one package. */
const marketplaceUpdateCheckCapability = defineCapability({
  id: 'marketplace.create_update_check',
  title: 'Check one package for an update',
  description:
    'Advisory only: nothing is reinstalled. Updates are applied through `POST /api/marketplace/updates`, ' +
    'which shows what each new version runs first. A body with `apply` is refused (400). 502 when ' +
    "the package's git remote can't be reached.",
  tier: 'act',
  area: null,
  areaNote: CHECK_NOTE,
  // Strict, so the retired `apply` is a 400, never a check a caller mistakes for an update.
  input: z.object({ name: z.string(), projectPath: z.string().optional() }).strict(),
  output: UpdateCheckResultsSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/update-checks',
      stability: 'stable',
      // The hand route's strict body took no `name`: one that disagrees is still a 400.
      bodyMustMatchPath: true,
      precheck: 'marketplace',
    },
  },
  httpErrors: { 404: { description: '`not_found`: package not installed' } },
  invoke: async (deps, { name, projectPath }) => {
    const { dorkHome, updateFlow, listAgentScopes } = marketplaceOf(deps);
    try {
      const project = await confinedProject(projectPath);
      // The flow checks one installation in this request's scope, so it cannot
      // tell "installed in another scope" (a scoped `unknown` result) from
      // "installed nowhere". This door sees every scope, so it answers the
      // second as a 404. Without a project, the scope is the global slice of the
      // every-scope scan, so nothing is walked twice.
      const everywhere = await scanInstallationRecords(dorkHome, {
        agents: listAgentScopes?.() ?? [],
      });
      const inScope = project
        ? await scanInstallationRecords(dorkHome, { projectPath: project })
        : everywhere.filter((r) => r.package.scope === 'global');
      if (![...everywhere, ...inScope].some((r) => installationUpdateName(r) === name)) {
        throw new PackageNotInstalledForUpdateError(name);
      }
      return await updateFlow.run({ name, installation: pickInstallation(inScope, name) });
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      logger.error(`[Marketplace] Failed to check package ${name} for updates`, err);
      if (err instanceof PackageNotInstalledForUpdateError) throw updateNotInstalled(err);
      throw marketplaceFailure(err);
    }
  },
});

/** The two checks, for the marketplace's bookkeeping domain. */
export const MARKETPLACE_CHECK_CAPABILITIES = [
  marketplaceDevLinkPreviewCapability,
  marketplaceUpdateCheckCapability,
] as const;
