/**
 * Agent identity routes -- always available, independent of Mesh.
 *
 * Provides CRUD for `.dork/agent.json` files via the shared manifest module.
 * All path parameters are boundary-validated. Moving an old persona into
 * SOUL.md is a capability (`services/mesh/doors/agent-persona-capability.ts`).
 *
 * ADR-0043: when MeshCore is provided, creating (`POST /`) and the PATCH
 * handler keep the Mesh DB cache in sync without waiting for the 5-min
 * reconciler. A folder that is already a project becomes an agent through the
 * mesh register door (`POST /api/mesh/agents`), not here.
 *
 * ## Who the Activity feed says registered an agent
 *
 * Creating is open to agents on purpose — `create_agent` is tier `act` (the
 * `agents.create_agent` capability), and `dorkos agent create` reaches `POST /` over HTTP
 * carrying the caller's `X-DorkOS-Agent` token whenever DorkOS spawned it. So
 * it reads WHO asked (`readActivityActor`) rather than asserting the person did
 * it; before DOR-1829 it hardcoded `user` / `'You'`, and an agent
 * that registered another agent appeared in the operator's own feed as something
 * they had done themselves. No person bar was added here for the same reason the
 * attribution had to be fixed: the caller may legitimately be a machine.
 *
 * @module routes/agents
 */
import { Hono, type Context } from 'hono';
import fs from 'fs/promises';
import { z } from 'zod';
import path from 'path';
import { readManifest } from '@dorkos/shared/manifest';
import { ResolveAgentsRequestSchema } from '@dorkos/shared/mesh-schemas';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { validateBoundaryOrDorkHome, BoundaryError, expandTilde } from '../lib/boundary.js';
import { createAgentWorkspace, AgentCreationError } from '../services/core/agent-creator.js';
import { updateAgentManifest, AgentUpdateError } from '../services/core/operator/agent-updater.js';
import { creditsAgentModelRefusal } from '../services/core/cloud/credits-model-gate.js';
import {
  refuseAgentExecutionWrites,
  refuseAgentSelfFilesFromNetwork,
} from '../middleware/agent-execution-gate.js';
import { logger } from '../lib/logger.js';
import { homeOf, resolveAgentHome } from '../services/core/agent-identity/index.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { readActivityActor } from '../services/record/activity/activity-actor.js';
import type { SyncFromDiskResult } from '@dorkos/mesh';
import { trustedCaller } from '../services/core/capabilities/index.js';
import { clearsTheAgentBar, readCallerAuthority } from '../lib/caller-authority.js';
import { turnIsClean } from '../services/core/operator/outside-words/outside-words-turn.js';
import { pinPersonCreatedAgent } from '../services/runtimes/claude-code/folder-settings/folder-config-consent.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { boundaryProblem } from '../http/problems/boundary-refusal.js';
import { creationProblem, missingPath, noAgentHere, updateProblem } from './agents-problems.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import { resolveAgentsDirectory } from '../lib/agents-home.js';
import { configManager } from '../services/core/config-manager.js';
import {
  cardTemplateGate,
  personTemplateGate,
  TemplateApprovalPendingError,
  TemplateDeclinedError,
  TemplateNeedsReviewError,
  type TemplateGate,
  type TemplateInspection,
} from '../services/core/agent-templates/template-gate.js';
import type { ConfirmationProvider } from '../services/marketplace-mcp/confirmation-provider.js';
import { DisclosedEffectsSchema } from '../services/marketplace/preview/disclosed-effects.js';
import {
  withRegisteredNickname,
  type RegisteredAgents,
} from '../lib/identity/registered-nickname.js';
import { computeTargetDir } from '../services/marketplace/flows/install-agent.js';
import { templateFromTrustedSource } from '../services/core/agent-templates/trusted-template-source.js';
import { type MarketplaceInstaller } from '../services/marketplace/installer/marketplace-installer.js';
import {
  DisclosureChangedError,
  InvalidPackageError,
} from '../services/marketplace/installer/errors.js';
import { CreateAgentOptionsSchema } from '@dorkos/shared/mesh-schemas';
import { PackageNameSchema } from '@dorkos/marketplace';

/** Minimal MeshCore interface for sync-on-write. */
interface MeshCoreLike {
  syncFromDisk(projectPath: string): Promise<SyncFromDiskResult>;
  /** Gives every agent its nickname before its face is served (DOR-3065). */
  ensureNicknames?(): Promise<void>;
  getByPath?: RegisteredAgents['getByPath'];
}

/**
 * What agent creation reads from services composed later in boot (DOR-2325).
 * Read lazily, per request: the marketplace's confirmation provider is built
 * after these routes are handed over.
 */
export interface AgentCreationDeps {
  /** The provider that raises a card when an agent creates from a template. */
  confirmationProvider?: () => ConfirmationProvider | undefined;
  /**
   * The marketplace installer and data directory, for creating an agent from a
   * marketplace package (DOR-2325). Absent while the marketplace is off.
   */
  marketplace?: () =>
    { installer: Pick<MarketplaceInstaller, 'install'>; dorkHome: string } | undefined;
}

/**
 * A marketplace agent package to create the agent from, with exactly what the
 * person was shown (DOR-2325): the installer stages it once, validates it,
 * holds it to this disclosure and these files, and creates the agent from the
 * staged copy.
 */
const PackageCreationSchema = z
  .object({
    // A listed package's name, never a path or an address: it also names the
    // folder the agent lands in, checked for a collision before the install.
    name: PackageNameSchema,
    marketplace: z.string().min(1).optional(),
    approvedDisclosure: DisclosedEffectsSchema,
    approvedContentHash: z.string().min(1),
  })
  .strict();

/** The identity a person chose in the creation flow, applied to a package's agent. */
const PackageAgentIdentitySchema = CreateAgentOptionsSchema.pick({
  displayName: true,
  icon: true,
  color: true,
  persona: true,
  runtime: true,
  capabilities: true,
  model: true,
  effort: true,
});

/** Body fields `POST /` reads itself, never passed to the creator. */
const TemplateDecisionSchema = z.object({
  /** The content hash a person was shown on a `needs_review` answer. */
  approvedTemplateHash: z.string().min(1).optional(),
  /** The token from an agent's earlier `requires_confirmation` answer. */
  confirmationToken: z.string().min(1).optional(),
});

/**
 * What a template brings, as a response carries it: every harness file with
 * its reason, and what its skills run and may do without asking.
 */
function templateOf(inspection: TemplateInspection) {
  return {
    source: inspection.source,
    contentHash: inspection.contentHash,
    findings: inspection.findings,
    settings: inspection.settings,
    disclosed: inspection.disclosed,
  };
}

/** Whether anything exists at `p`. */
async function pathExists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false
  );
}

/**
 * Where `createAgentWorkspace` will put an agent, worked out the same way, so a
 * card names the folder the agent really lands in.
 */
function landingDirectory(body: { name?: unknown; directory?: unknown }): string {
  if (typeof body.directory === 'string' && body.directory.length > 0) {
    return path.resolve(expandTilde(body.directory));
  }
  return path.resolve(
    resolveAgentsDirectory(configManager.get('agents').defaultDirectory),
    typeof body.name === 'string' ? body.name : ''
  );
}

/** What the agent identity routes read. */
export interface AgentsRouterDeps extends AgentCreationDeps {
  /** The registry, for DB sync after writes; absent when the mesh did not start. */
  meshCore?: MeshCoreLike;
  /** Where a registration is recorded; absent in a test that does not watch it. */
  activity?: ActivityService;
}

/** The path query parameter, as Express read it: a repeated key is an array. */
function rawPathOf(c: Context<ApiEnv>): string {
  return readQuery(c).path as string;
}

/**
 * Create the agent identity routes.
 *
 * @param deps - The registry, the activity feed, and what creation reads lazily
 * @returns The routes, to mount at `/api/agents`.
 */
export function createAgentsRoutes(deps: AgentsRouterDeps = {}): Hono<ApiEnv> {
  const { meshCore, activity: activityService } = deps;
  const router = new Hono<ApiEnv>();

  // `GET /api/agents/current` is the mount's `agent.current`
  // (`services/mesh/doors/agent-current-capability.ts`, DOR-4978).

  // POST /api/agents/lookups
  // Batch resolve agents for multiple paths (avoids N+1 in DirectoryPicker)
  router.post('/lookups', async (c) => {
    try {
      const result = ResolveAgentsRequestSchema.safeParse(readJsonBody(c));
      if (!result.success) {
        return validationProblem(c, result.error);
      }
      await meshCore?.ensureNicknames?.();
      const agents: Record<string, AgentManifest | null> = {};
      await Promise.all(
        result.data.paths.map(async (p) => {
          try {
            const resolvedP = await validateBoundaryOrDorkHome(p);
            const manifest = await readManifest(resolvedP);
            const home = homeOf(resolveAgentHome(resolvedP)) ?? resolvedP;
            agents[p] = manifest && withRegisteredNickname(manifest, home, meshCore);
          } catch {
            agents[p] = null;
          }
        })
      );
      return c.json({ agents });
    } catch (err) {
      logger.error('[agents] POST /lookups failed', { err });
      return problem(c, 'internal_error');
    }
  });

  // POST /api/agents
  // Full creation pipeline: mkdir + scaffold + optional template + register
  /**
   * Create the agent a marketplace package brings (DOR-2325), through the
   * installer: one staged copy, validated, held to what the person was shown,
   * and installed where marketplace agents live so updates find it. A person
   * only: an agent installs a marketplace agent with `marketplace_install`,
   * which asks a person.
   */
  const createFromPackage = async (
    c: Context<ApiEnv>,
    body: Record<string, unknown>
  ): Promise<Response> => {
    if (body.template !== undefined) {
      return problem(c, 'invalid_request', {
        detail: 'Send a template or a package to create the agent from, not both.',
      });
    }
    if (!trustedCaller(readCallerAuthority(honoRequestFacts(c)))) {
      return problem(c, 'operator_only', {
        detail:
          'Only a person creates an agent from a package here. Agents use marketplace_install.',
      });
    }
    const marketplace = deps.marketplace?.();
    if (!marketplace) {
      return problem(c, 'temporarily_unavailable', {
        detail: 'The marketplace isn’t running on this server.',
      });
    }
    const pkg = PackageCreationSchema.safeParse(body.package);
    const identity = PackageAgentIdentitySchema.safeParse(body);
    if (!pkg.success) {
      return validationProblem(c, pkg.error);
    }
    if (!identity.success) {
      return validationProblem(c, identity.error);
    }
    // One agent per package: it lives where marketplace agents live, so a
    // second one would replace the first.
    const target = computeTargetDir(
      marketplace.dorkHome,
      { type: 'agent', name: pkg.data.name },
      undefined
    );
    if (await pathExists(target)) {
      return problem(c, 'conflict', {
        detail: 'This agent is already on your team. Find it there, or remove it first.',
      });
    }
    try {
      const result = await marketplace.installer.install({
        name: pkg.data.name,
        ...(pkg.data.marketplace !== undefined && { marketplace: pkg.data.marketplace }),
        approvedDisclosure: pkg.data.approvedDisclosure,
        approvedContentHash: pkg.data.approvedContentHash,
        agentIdentity: identity.data,
      });
      const manifest = await readManifest(result.installPath);
      if (!manifest) throw new Error('The agent was installed, but its manifest could not be read');
      const agent = withRegisteredNickname(manifest, result.installPath, meshCore);
      return c.json({ ...agent, _path: result.installPath }, 201);
    } catch (err) {
      if (err instanceof DisclosureChangedError) {
        return problem(c, 'precondition_failed', {
          detail: 'This package changed what it runs since you looked. Review it again.',
        });
      }
      if (err instanceof InvalidPackageError) {
        return problem(c, 'invalid_request', {
          detail: 'This package didn’t pass its checks.',
          extensions: { errors: err.errors },
        });
      }
      throw err;
    }
  };

  router.post('/', async (c) => {
    try {
      const body = readJsonBody(c) as Record<string, unknown> | undefined;
      if (body?.package !== undefined) return await createFromPackage(c, body);
      const decision = TemplateDecisionSchema.safeParse(body ?? {});
      if (!decision.success) {
        return validationProblem(c, decision.error);
      }
      // A template is cloned into a staging folder and shown before it lands
      // (DOR-2325): a person is disclosed what it brings; anyone else gets a
      // card, unless it is a built-in template that brings nothing that runs
      // on its own and the install is Trusted (spec `trusted-by-default-flip`
      // §5.10). There is no ungated way to create from a template.
      let templateGate: TemplateGate | undefined;
      if (body?.template !== undefined) {
        const facts = honoRequestFacts(c);
        const identity = facts.agentIdentity;
        templateGate = trustedCaller(readCallerAuthority(facts))
          ? personTemplateGate(decision.data.approvedTemplateHash)
          : cardTemplateGate({
              provider: deps.confirmationProvider?.(),
              agentName: typeof body.name === 'string' ? body.name : '',
              directory: landingDirectory(body),
              ...(decision.data.confirmationToken && {
                confirmationToken: decision.data.confirmationToken,
              }),
              ...(identity && { requestedBy: identity.displayName || identity.agentPath }),
              trustedSource: await templateFromTrustedSource(body.template, identity),
            });
      }
      // `skipTemplateDownload` is the marketplace install's own switch: it skips
      // the existing-folder check and the template gate, which only the
      // installer's staged copy may do. Never taken from a request.
      const { skipTemplateDownload: _internalOnly, ...options } = body ?? {};
      // A new agent that will run on DorkOS credits names a model credits serve
      // (DOR-2636). Nobody has allowed it onto credits yet, so only credits as
      // the machine default can put it there.
      if (typeof options.model === 'string') {
        const refusal = await creditsAgentModelRefusal({
          agentId: undefined,
          runtime: typeof options.runtime === 'string' ? options.runtime : undefined,
          account: typeof options.account === 'string' ? options.account : null,
          model: options.model,
          accountNamedNow: false,
        });
        if (refusal) return problem(c, 'invalid_request', { detail: refusal });
      }
      // A person asking is what the owner-made record trusts (spec
      // `fewer-asks` §7.3); an agent's own token is read from the audit scope,
      // and counts only from a live agent whose turns read nothing from outside.
      const facts = honoRequestFacts(c);
      const byPerson = clearsTheAgentBar(facts);
      const agent = facts.agentIdentity;
      const agentTurnClean =
        !byPerson &&
        agent !== undefined &&
        agent.inactive === undefined &&
        turnIsClean({ agentPath: agent.agentPath });
      const result = await createAgentWorkspace(options, meshCore, {
        ...(templateGate ? { templateGate } : {}),
        ...(byPerson ? { madeByPerson: true as const } : {}),
        ...(agentTurnClean ? { agentTurnClean: true as const } : {}),
      });
      // A person's new agent runs on the runtime they picked; an agent's new
      // agent waits for a person's card (DOR-3459).
      if (byPerson) {
        pinPersonCreatedAgent(result.manifest.id, result.path);
      }

      // Fire-and-forget activity event for agent registration
      if (activityService) {
        await activityService.emit({
          // `dorkos agent create` is the busiest caller of this route and runs
          // inside spawned agent sessions, so read the caller rather than assume.
          ...readActivityActor(honoRequestFacts(c)),
          category: 'agent',
          eventType: 'agent.registered',
          resourceType: 'agent',
          resourceId: result.manifest.id,
          resourceLabel: result.manifest.name,
          summary: `Registered agent ${result.manifest.name}`,
          linkPath: '/agents',
        });
      }

      // (The agent-created seam already fired inside `createAgentWorkspace` —
      // no extra notify here.)
      return c.json(
        {
          ...result.manifest,
          _path: result.path,
          ...(result.meta ? { _meta: result.meta } : {}),
        },
        201
      );
    } catch (err) {
      if (err instanceof TemplateNeedsReviewError) {
        return problem(c, 'needs_review', {
          detail: err.message,
          extensions: { template: templateOf(err.inspection) },
        });
      }
      if (err instanceof TemplateApprovalPendingError) {
        return c.json(
          {
            status: err.status,
            confirmationToken: err.token,
            message: err.message,
            template: templateOf(err.inspection),
            ...(err.reason ? { reason: err.reason } : {}),
          },
          202
        );
      }
      if (err instanceof TemplateDeclinedError) {
        return problem(c, 'declined', { detail: err.message });
      }
      if (err instanceof AgentCreationError) return creationProblem(c, err);
      logger.error('[agents] POST / failed', { err });
      return problem(c, 'internal_error');
    }
  });

  // PATCH /api/agents/current?path=/path/to/project
  // Update agent fields by path
  // An agent's runtime, model and effort move every schedule that follows it,
  // so an agent changing them is sent to the tool that asks a person (DOR-2328).
  router.patch(
    '/current',
    refuseAgentExecutionWrites,
    refuseAgentSelfFilesFromNetwork,
    async (c) => {
      try {
        const rawPath = rawPathOf(c);
        if (!rawPath) return missingPath(c);
        // Written to the home the path resolves to — the same one GET answered
        // from — so an editor opened on a worktree or checkout changes the agent,
        // never the branch's committed copy (spec `agent-home-desk` §3.2 row 9).
        const agentPath = homeOf(resolveAgentHome(await validateBoundaryOrDorkHome(rawPath)));
        if (!agentPath) return noAgentHere(c);

        // Manifest guards + write live in the shared agent-updater service so the
        // `update_agent` MCP tool enforces the exact same rules (ADR-0043 sync
        // included) without re-implementing them. Only a person turns off reading
        // outside text (DOR-3969).
        const body = readJsonBody(c);
        const byPerson = clearsTheAgentBar(honoRequestFacts(c));
        const updated = await updateAgentManifest({ agentPath, body, meshCore, byPerson });
        return c.json(updated);
      } catch (err) {
        if (err instanceof BoundaryError) return boundaryProblem(c, err);
        if (err instanceof AgentUpdateError) return updateProblem(c, err);
        logger.error('[agents] PATCH /current failed', { err });
        return problem(c, 'internal_error');
      }
    }
  );

  return router;
}
