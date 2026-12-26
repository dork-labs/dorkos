/**
 * Marketplace routes: `/packages/:name/{preview,install,uninstall,update-checks}`: act on one package. Checking its files and keeping its leftover ones are `marketplace.check_files` and `marketplace.keep_files` on the capability mount.
 *
 * @module routes/marketplace/package-actions
 */
import { z } from 'zod';
import type { PackageType } from '@dorkos/marketplace';
import { logger } from '../../lib/logger.js';
import { disclosedEffectsOf } from '../../services/marketplace/preview/disclosed-effects.js';
import type { ApprovedPackage } from '../../services/marketplace/consent/global-plugin-consent.js';
import type { OwnerConfirmedInstallContent } from '../../services/marketplace/installer/metadata.js';
import { packageContentHash } from '../../services/marketplace/lib/content-hash.js';
import {
  installationUpdateName,
  PackageNotInstalledForUpdateError,
  pickInstallation,
} from '../../services/marketplace/flows/update-selection.js';
import { assertPackageName } from '../../services/marketplace/lib/package-paths.js';
import { scanInstallationRecords } from '../../services/marketplace/installed-scanner.js';
import { trustedCaller } from '../../services/core/capabilities/index.js';
import { readCallerAuthority } from '../../lib/caller-authority.js';
import type { MarketplaceRouteDeps, MarketplaceRoutes } from '../marketplace.js';
import type { MarketplaceRouteContext } from './context.js';
import { readJsonBody } from '@dorkos/http-kit';
import { honoRequestFacts } from '../../http/request-facts.js';
import { runFrontDoorWrite } from '../front-door-step-up.js';
import { errorResponse, InstallRequestBodySchema, validationFailed } from './shared.js';

/** Body schema for `POST /api/marketplace/packages/:name/uninstall`. */
const UninstallRequestBodySchema = z.object({
  purge: z.boolean().optional(),
  projectPath: z.string().optional(),
});

/**
 * Body schema for `POST /api/marketplace/packages/:name/update-checks`: an advisory
 * check, nothing else. Strict, so the retired `apply` is refused with a 400
 * rather than silently read as a check: an update is applied only through
 * `POST /updates`, which shows what it runs first (DOR-2306).
 */
const UpdateRequestBodySchema = z
  .object({
    projectPath: z.string().optional(),
  })
  .strict();

/**
 * Register the `/packages/:name/{preview,install,uninstall,update-checks}` routes on
 * the marketplace router.
 *
 * @param app - The marketplace routes.
 * @param deps - The router's injected dependencies.
 * @param ctx - The helpers every route group shares.
 */
export function mountPackageActionRoutes(
  app: MarketplaceRoutes,
  deps: MarketplaceRouteDeps,
  ctx: MarketplaceRouteContext
): void {
  const {
    installer,
    uninstallFlow,
    updateFlow,
    dorkHome,
    onPluginsChanged,
    listAgentScopes,
    consent,
  } = deps;
  const { authorize, gateResponse, confineProjectPath, askAboutAgentInstall } = ctx;

  // POST /packages/:name/previews -- build a PermissionPreview without installing
  app.post('/packages/:name/previews', async (c) => {
    const name = c.req.param('name');
    const parsed = InstallRequestBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationFailed(c, parsed.error);

    try {
      // The same confinement the three sibling mutation routes apply, and the
      // one this route most needs: preview is the only one of the four that is
      // NOT tier-gated, and it READS. `PermissionPreviewBuilder` joins
      // `projectPath` into an install root and the conflict detector walks it,
      // so an unbounded preview answers "does this directory exist, and what is
      // in it" for any absolute path on the machine, with no approval card in
      // the way.
      const confined = await confineProjectPath(c, parsed.data.projectPath);
      if (confined.refused) return confined.refused;
      const { preview, manifest, packagePath } = await installer.preview({
        name,
        ...parsed.data,
        ...(confined.projectPath !== undefined && { projectPath: confined.projectPath }),
      });
      // `disclosed` is what an install is held to and `contentHash` the files
      // it binds: the caller shows them and sends them back as
      // `approvedDisclosure` and `approvedContentHash` (DOR-2306).
      return c.json({
        preview,
        manifest,
        packagePath,
        disclosed: disclosedEffectsOf(preview),
        contentHash: await packageContentHash(packagePath),
      });
    } catch (err) {
      logger.error(`[Marketplace] Failed to preview package ${name}`, err);
      return errorResponse(c, err);
    }
  });

  // POST /packages/:name/install -- install a marketplace package
  //
  // TODO: SSE clone progress (see services/discovery/scan-stream pattern).
  // The spec mentions optional streaming for clone progress; we ship the
  // unary JSON response first and will wire a dedicated `/install/stream`
  // variant in a follow-up rather than ship a half-implemented SSE here.
  app.post('/packages/:name/install', async (c) => {
    const name = c.req.param('name');
    const parsed = InstallRequestBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationFailed(c, parsed.error);

    try {
      const confined = await confineProjectPath(c, parsed.data.projectPath);
      if (confined.refused) return confined.refused;
      // `marketplace.install` is tier `act`, so this passes for every caller
      // today and no approval card appears for a person clicking Install. It is
      // gated anyway so the route answers to the capability's declared tier
      // rather than to nothing: raise that tier and this route follows.
      const decision = await authorize(c, 'marketplace.install', {
        name,
        ...(parsed.data.marketplace !== undefined && { marketplace: parsed.data.marketplace }),
        ...(parsed.data.projectPath !== undefined && { projectPath: parsed.data.projectPath }),
      });
      if (decision.outcome !== 'allowed') return gateResponse(c, decision);
      const { approvedDisclosure, approvedContentHash, confirmationToken, ...request } =
        parsed.data;
      const global = confined.projectPath === undefined;
      let approved: ApprovedPackage | undefined;
      let heldTo = approvedDisclosure;
      let heldToFiles: string | undefined;
      let heldToType: PackageType | undefined;
      const person = trustedCaller(readCallerAuthority(honoRequestFacts(c))) !== undefined;
      if (person) {
        // The person saw what it runs and which files: the installer holds the
        // install to the disclosure, and consent records it only when the
        // installed copy hashes the same (DOR-2306).
        if (approvedDisclosure && approvedContentHash) {
          approved = { disclosed: approvedDisclosure, contentHash: approvedContentHash };
        }
      } else {
        // An agent's global install can load into every session, and an agent
        // package lands in a folder whose sessions run its skills, wherever
        // the call was scoped: both wait on a card (DOR-2306, DOR-2325).
        const asked = await askAboutAgentInstall(
          c,
          {
            ...request,
            ...(confined.projectPath !== undefined && { projectPath: confined.projectPath }),
          },
          confirmationToken,
          global
        );
        if ('refused' in asked) return asked.refused;
        // Held to the files and the type the preview fetched, card or not: the
        // install is a second fetch, and a source that serves something else
        // to it is refused before anything lands (DOR-2325).
        heldToFiles = asked.contentHash;
        heldToType = asked.packageType;
        if (!('unasked' in asked)) {
          approved = asked.approved;
          // Held to what was previewed either way: a source that changes what
          // it runs before the install lands is refused, card or not.
          heldTo = asked.previewed;
        }
      }
      const installInput = {
        name,
        ...request,
        ...(heldTo !== undefined && { approvedDisclosure: heldTo }),
        ...(heldToFiles !== undefined && { approvedContentHash: heldToFiles }),
        ...(heldToType !== undefined && { approvedPackageType: heldToType }),
        ...(confined.projectPath !== undefined && { projectPath: confined.projectPath }),
      };
      const install = async (
        confirmedContent?: OwnerConfirmedInstallContent
      ): Promise<Response> => {
        try {
          const result = confirmedContent
            ? await installer.install(installInput, confirmedContent)
            : await installer.install(installInput);
          // After the install landed, never before: a failed install records nothing.
          await consent.settle(
            { installPath: result.installPath, type: result.type, global },
            approved
          );
          // Report the RESOLVED manifest name, never the raw `:name` route param.
          // For `dorkos install ./local/path` or `github:user/repo` the param is
          // an install identifier, not the package name, and consumers (Harness
          // Sync auto-projection) look up `.dork/plugins/<packageName>` (DOR-264).
          onPluginsChanged({
            projectPath: parsed.data.projectPath,
            packageName: result.packageName,
            action: 'install',
          });
          return c.json(result);
        } catch (err) {
          logger.error(`[Marketplace] Failed to install package ${name}`, err);
          return errorResponse(c, err);
        }
      };
      // An agent's install already waited on its card above, where one was owed.
      if (!person) return await install();
      const confirmedContent: OwnerConfirmedInstallContent | undefined =
        !global && approved
          ? { kind: 'owner-step-up', contentHash: approved.contentHash }
          : undefined;
      // A person's install brings new code, so the owner confirms it's them (DOR-4355).
      return await runFrontDoorWrite(c, {
        kind: 'marketplace.install',
        target: name,
        input: {
          ...installInput,
          ...(approved !== undefined && { consentContentHash: approved.contentHash }),
        },
        reason: `Install ${name}, which can run new code here.`,
        subject: 'which code runs here',
        run: () => install(),
        ...(confirmedContent && { runConfirmed: () => install(confirmedContent) }),
      });
    } catch (err) {
      logger.error(`[Marketplace] Failed to install package ${name}`, err);
      return errorResponse(c, err);
    }
  });

  // POST /packages/:name/uninstall -- remove an installed package
  app.post('/packages/:name/uninstall', async (c) => {
    const name = c.req.param('name');
    const parsed = UninstallRequestBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationFailed(c, parsed.error);

    // Ahead of the tier gate on purpose. Unlike every other route here, this
    // one's `:name` is not an install identifier to be resolved — it is joined
    // straight into `dorkHome` by the flow, and the router decodes params after
    // routing, so `..%2F..%2Fvictim` arrives as a working climb. Refusing it
    // here also means no approval card is ever raised for an uninstall that
    // could not name a real package.
    try {
      assertPackageName(name);
    } catch (err) {
      return errorResponse(c, err);
    }

    try {
      const confined = await confineProjectPath(c, parsed.data.projectPath);
      if (confined.refused) return confined.refused;
      // The door DOR-467 closed. `marketplace.uninstall` is the one `destructive`
      // capability, and this route used to remove a package with no tier check,
      // no approval and no attribution — which is what `dorkos uninstall`, the
      // verb the seeded skill pack taught every agent, rides.
      //
      // The arguments are gated in the capability's own schema shape, so the
      // approval a person grants here binds to the same hash `dorkos call
      // marketplace.uninstall` would produce: a token minted on one surface is
      // honored on the other, and neither can be replayed for a different action.
      const decision = await authorize(c, 'marketplace.uninstall', {
        name,
        ...parsed.data,
      });
      if (decision.outcome !== 'allowed') return gateResponse(c, decision);
      const result = await uninstallFlow.uninstall({
        name,
        ...parsed.data,
        ...(confined.projectPath !== undefined && { projectPath: confined.projectPath }),
      });
      // A removed global package's approvals go with it, so the same bytes put
      // back later are asked about again (DOR-2306).
      if (confined.projectPath === undefined) consent.removed(result.packageName);
      // Resolved name, not the raw route param — see the install route (DOR-264).
      onPluginsChanged({
        projectPath: parsed.data.projectPath,
        packageName: result.packageName,
        action: 'uninstall',
      });
      return c.json(result);
    } catch (err) {
      logger.error(`[Marketplace] Failed to uninstall package ${name}`, err);
      return errorResponse(c, err);
    }
  });

  // POST /packages/:name/update-checks -- advisory update check of one package.
  //
  // Advisory only. Applying an update goes through `POST /updates`, whose body
  // carries what the person was shown each new version runs (DOR-2306); this
  // body schema is strict, so a retired `apply: true` is a 400, never a check
  // that a caller mistakes for an update.
  app.post('/packages/:name/update-checks', async (c) => {
    const name = c.req.param('name');
    const parsed = UpdateRequestBodySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!parsed.success) return validationFailed(c, parsed.error);

    try {
      const confined = await confineProjectPath(c, parsed.data.projectPath);
      if (confined.refused) return confined.refused;
      // The flow checks one installation in this request's scope, so it cannot
      // tell "installed in another scope" (a scoped `unknown` result) from
      // "installed nowhere". The route can see every scope, so it answers the
      // second as a 404. Without a project, the scope is the global slice of the
      // every-scope scan, so nothing is walked twice.
      const everywhere = await scanInstallationRecords(dorkHome, {
        agents: listAgentScopes?.() ?? [],
      });
      const inScope = confined.projectPath
        ? await scanInstallationRecords(dorkHome, { projectPath: confined.projectPath })
        : everywhere.filter((r) => r.package.scope === 'global');
      if (![...everywhere, ...inScope].some((r) => installationUpdateName(r) === name)) {
        throw new PackageNotInstalledForUpdateError(name);
      }
      return c.json(await updateFlow.run({ name, installation: pickInstallation(inScope, name) }));
    } catch (err) {
      logger.error(`[Marketplace] Failed to check package ${name} for updates`, err);
      return errorResponse(c, err);
    }
  });
}
