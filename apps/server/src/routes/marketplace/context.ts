/**
 * Marketplace routes: What every marketplace route group shares: the tier gate, the boundary and query checks, and the approval asks, built once per router on its dependencies.
 *
 * @module routes/marketplace/context
 */
import type { Context } from 'hono';
import { z } from 'zod';
import type { PackageType } from '@dorkos/marketplace';
import { disclosedEffectsOf } from '../../services/marketplace/preview/disclosed-effects.js';
import {
  activationEffectsOf,
  globalPackageExists,
  GLOBALLY_ACTIVATED_TYPES,
  type ApprovedPackage,
} from '../../services/marketplace/consent/global-plugin-consent.js';
import { packageContentHash } from '../../services/marketplace/lib/content-hash.js';
import { disclosesAnything, type DisclosedEffects } from '@dorkos/shared/marketplace-schemas';
import {
  WITHDRAW_PENDING_HINT,
  type ConfirmationRequest,
} from '../../services/marketplace-mcp/confirmation-provider.js';
import { computeTargetDir } from '../../services/marketplace/flows/install-agent.js';
import type {
  ApprovableUpdate,
  InstalledUpdatesDeps,
} from '../../services/marketplace/flows/update-installed.js';
import { validateBoundary, BoundaryError } from '../../lib/boundary.js';
import {
  APPROVAL_TOKEN_HEADER,
  authorizeCapability,
  trustedCaller,
  type AuthorizeDecision,
} from '../../services/core/capabilities/index.js';
import { readCallerAuthority } from '../../lib/caller-authority.js';
import { keyWritesOf } from '../../lib/program-reach/key-writes.js';
import { problem } from '@dorkos/http-kit';
import { gateResponse } from '../capability-refusals.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import type { MarketplaceRouteDeps } from '../marketplace.js';
import { InstallRequestBodySchema, type UpdateRefusal } from './shared.js';

/** The request context every marketplace route answers on. */
export type MarketplaceContext = Context<ApiEnv>;

/**
 * Build the helpers every marketplace route group shares, on the router's
 * dependencies.
 *
 * @param deps - The router's injected dependencies.
 * @returns The shared helpers.
 */
export function createRouteContext(deps: MarketplaceRouteDeps) {
  const {
    installer,
    updateFlow,
    dorkHome,
    onPluginsChanged,
    listAgentScopes,
    capabilityRegistry,
    confirmationProvider,
  } = deps;

  /**
   * Run the tier gate for the capability this route is about to perform itself.
   *
   * These routes predate the Capability Registry and own a response contract the
   * cockpit and `dorkos install|uninstall` already depend on, so they cannot be
   * re-pointed at `registry.invoke` without changing what those callers receive.
   * What they CAN do — and until DOR-467 did not — is answer to the same gate.
   *
   * The caller that clears {@link trustedCaller} skips it, and that is the whole
   * cockpit story: a person clicking Uninstall sends no `X-DorkOS-Agent` header
   * and no approval token, so they are the caller `resolveDecisionAuthority`
   * already lets DECIDE approvals — asking them to approve their own click would
   * be a card for something they just did. An agent following its instructions
   * carries `DORKOS_AGENT_TOKEN`, so `dorkos uninstall` from inside a session
   * presents an identity and is gated, which is the door this ticket closes.
   *
   * @param c - The request, for the caller's identity and approval token.
   * @param id - The capability id whose tier governs this effect.
   * @param input - The effect's arguments, parsed against that capability's schema.
   * @param change - For a capability that binds its approval to a described
   *   change (`marketplace.link`): that description.
   * @returns What the gate decided. Proceed only on `allowed`.
   */
  const authorize = async (
    c: MarketplaceContext,
    id: string,
    input: unknown,
    change?: string
  ): Promise<AuthorizeDecision> => {
    const registry = capabilityRegistry();
    if (!registry) {
      // Fail closed: with no registry there is no tier to read and nobody to ask,
      // and treating "not wired yet" as "allowed" is how a wiring mistake becomes
      // an unreviewed destructive action.
      return {
        outcome: 'denied',
        payload: {
          status: 'denied',
          capabilityId: id,
          capabilityTitle: id,
          tier: 'destructive',
          reason: 'enforcement_unavailable',
          approvable: false,
          message: "DorkOS can't check permissions right now, so nothing ran. Try again soon.",
        },
      };
    }
    const facts = honoRequestFacts(c);
    const identity = facts.agentIdentity;
    const header = facts.headers[APPROVAL_TOKEN_HEADER];
    const approvalToken = (Array.isArray(header) ? header[0] : header)?.trim();
    const trusted = trustedCaller(readCallerAuthority(facts));
    // So a yes to a program's key is for that key alone.
    const keyWrites = keyWritesOf({ identity, user: facts.user });
    return authorizeCapability(
      registry,
      id,
      input,
      {
        ...(trusted ? { trusted } : {}),
        ...(identity ? { identity } : {}),
        ...(approvalToken ? { approvalToken } : {}),
        ...(keyWrites ? { keyWrites } : {}),
        retryChannel: 'http-header',
      },
      change !== undefined ? { change } : {}
    );
  };

  /**
   * Confine a body-supplied `projectPath` to the directory boundary, answering
   * `403` with a message that names the field, and hand back the CANONICAL
   * spelling of the path it accepted.
   *
   * Kept separate from the catch blocks below so a boundary refusal raised
   * DEEPER in the install pipeline — a `./local/path` install identifier
   * pointing off the boundary, refused by the package resolver — is not
   * mislabelled as a `projectPath` problem. That one falls through to
   * {@link mapErrorToStatus}.
   *
   * ## Why the canonical path is returned rather than discarded (DOR-711)
   *
   * `validateBoundary` realpaths what it validates, and this helper used to
   * throw that result away, leaving every route below to act on the raw body
   * string. Two spellings of one project directory — `/work/proj` and a
   * symlink `/work/current` pointing at it — then produced two different
   * install targets for one directory, which is one directory being installed
   * into under two names. The install engine's per-target lock now resolves its
   * own key too, so it holds either way; passing the canonical path is the
   * other half, and it also keeps the path an install is RECORDED against the
   * same one it was CHECKED against.
   *
   * Only the EFFECT is re-pointed — the install, uninstall, update and preview
   * calls, which are what compute an install target on disk. Two things
   * deliberately keep the caller's own spelling:
   *
   * - **The tier gate.** An approval token binds to the arguments the caller
   *   sent, and `dorkos call marketplace.uninstall` must still mint a token
   *   this route honours, so rewriting the hashed arguments would break that
   *   parity.
   * - **{@link MarketplaceRouteDeps.onPluginsChanged}.** It is a notification
   *   keyed to the caller's project, not a filesystem write, and its listeners
   *   match it against project paths spelled the way the person picked them.
   *
   * Neither is load-bearing for the race: the install engine resolves its own
   * lock key from the filesystem, so it holds however the caller spelled the
   * path.
   *
   * @param c - The request to answer.
   * @param projectPath - The body's `projectPath`, when it sent one.
   * @returns `{ refused }` carrying the sent `403`, or `{ projectPath }` with
   *   the canonical path (or `undefined` when the body sent none). Callers must
   *   `return` the refusal so the effect below never runs.
   */
  const confineProjectPath = async (
    c: MarketplaceContext,
    projectPath: string | undefined
  ): Promise<{ refused: Response } | { refused?: undefined; projectPath?: string }> => {
    if (!projectPath) return {};
    try {
      return { projectPath: await validateBoundary(projectPath) };
    } catch (err) {
      if (err instanceof BoundaryError) {
        return {
          refused: problem(c, 'outside_boundary', {
            detail: '`projectPath` is outside the folders DorkOS may use.',
          }),
        };
      }
      throw err;
    }
  };

  /** What the all-packages update door needs, shared with the MCP tools (DOR-2195). */
  const updateDeps: InstalledUpdatesDeps = {
    dorkHome,
    updateFlow,
    listAgentScopes,
    onPluginsChanged,
  };

  /**
   * Whether `marketplace.install` could ask a person to approve this caller's
   * reinstall. A batch cannot carry one approval token per package, so a batch
   * that could need one is refused before any gate runs — calling the gate would
   * raise an approval request nobody could ever redeem.
   */
  const batchNeedsApproval = (c: MarketplaceContext): boolean => {
    const tier = capabilityRegistry()?.get('marketplace.install')?.tier;
    if (tier === undefined || tier === 'observe' || tier === 'act') return false;
    return !trustedCaller(readCallerAuthority(honoRequestFacts(c)));
  };

  /**
   * Preview an agent's install and ask a person with the card
   * `marketplace_install` raises, bound to the package, what it runs and its
   * staged files, and saying who asked, the version and where it comes from:
   *
   * - an agent package, always, wherever the call was scoped: it lands in
   *   `agents/<name>/`, whose sessions run its skills (DOR-2325); the card
   *   names that folder and binds it, and the install is held to the files
   *   the card showed;
   * - a global install that runs anything on its own or replaces a global
   *   package (DOR-2306).
   *
   * A project install of any other type is not asked about here: its hooks
   * are gated when projected.
   *
   * @returns What the install is held to (always the previewed content hash
   *   and type, DOR-2325), and the person's approval when a card was granted;
   *   `unasked` for a project install no card covers; or the response that
   *   ends the request unrun.
   */
  const askAboutAgentInstall = async (
    c: MarketplaceContext,
    request: z.infer<typeof InstallRequestBodySchema>,
    token: string | undefined,
    global: boolean
  ): Promise<
    | { refused: Response }
    | ({ contentHash: string; packageType: PackageType } & (
        { unasked: true } | { previewed: DisclosedEffects | undefined; approved?: ApprovedPackage }
      ))
  > => {
    const name = c.req.param('name') ?? '';
    const staged = await installer.preview({ name, ...request });
    const previewed = disclosedEffectsOf(staged.preview) ?? undefined;
    // What the install is held to, asked about or not (DOR-2325).
    const contentHash = await packageContentHash(staged.packagePath);
    const packageType = staged.manifest.type;
    const agentPackage = packageType === 'agent';
    if (!agentPackage) {
      if (!global) return { unasked: true, contentHash, packageType };
      const activated = GLOBALLY_ACTIVATED_TYPES.has(staged.manifest.type);
      const replaces = await globalPackageExists(dorkHome, staged.manifest.name);
      const runs = disclosesAnything(activationEffectsOf(previewed ?? null));
      if (!activated || (!replaces && !runs)) return { previewed, contentHash, packageType };
    }

    const identity = c.get('agentIdentity');
    const confirmation: ConfirmationRequest = {
      packageName: name,
      ...(request.marketplace !== undefined && { marketplace: request.marketplace }),
      operation: 'install',
      preview: staged.preview,
      contentHash,
      // Where an agent package lands is bound, not only shown: its folder is
      // where the new agent's sessions run.
      ...(agentPackage && {
        packageType: 'agent',
        projectPath: computeTargetDir(dorkHome, staged.manifest, request.projectPath),
      }),
      origin: {
        version: staged.manifest.version,
        ...((request.source ?? request.marketplace) !== undefined && {
          source: request.source ?? request.marketplace,
        }),
      },
      ...(identity && {
        requestedBy: identity.displayName || identity.agentPath,
        // So the agent that raised the card can take it back (DOR-4965).
        requestedByPath: identity.agentPath,
      }),
    };
    const answer = token
      ? await confirmationProvider.resolveToken(token, confirmation)
      : await confirmationProvider.requestInstallConfirmation(confirmation);
    if (answer.status === 'pending') {
      return {
        refused: c.json(
          {
            status: 'requires_confirmation',
            confirmationToken: answer.token,
            approvalId: answer.approvalId,
            preview: staged.preview,
            message:
              `${answer.reason ? `${answer.reason} ` : ''}A person must approve this install in ` +
              'DorkOS first: ' +
              (agentPackage
                ? 'it adds an agent whose sessions run what the package brings. '
                : 'it runs things on its own in every session, or replaces a package that does. ') +
              'Send the same request again with this confirmationToken once they have. ' +
              WITHDRAW_PENDING_HINT,
          },
          202
        ),
      };
    }
    if (answer.status === 'declined') {
      return {
        refused: problem(c, 'declined', {
          detail: 'A person said no, or the approval ended. Nothing was installed.',
        }),
      };
    }
    return {
      previewed,
      approved: { disclosed: previewed ?? null, contentHash },
      contentHash,
      packageType,
    };
  };

  /**
   * Ask a person about an agent's update, or resolve the card they were
   * asked with: the same confirmation `marketplace_update` raises, over the
   * same provider, so a card and its binding mean one thing on both surfaces.
   *
   * @param updates - The reinstalls the person is asked about.
   * @param token - The token a retry presents, when it has one.
   * @param requester - The asking agent's card label and verified home, when known.
   * @returns The person's yes, with the signed-in account that gave it when
   *   login is on, else the refusal.
   */
  const askAboutUpdates = async (
    updates: ApprovableUpdate[],
    token: string | undefined,
    requester: { requestedBy: string; requestedByPath: string } | undefined
  ): Promise<UpdateRefusal | { kind: 'approved'; decidedByUserId?: string }> => {
    const request: ConfirmationRequest = {
      packageName: [...new Set(updates.map((u) => u.packageName))].join(', '),
      operation: 'update',
      updates,
      ...requester,
    };
    const confirmation = token
      ? await confirmationProvider.resolveToken(token, request)
      : await confirmationProvider.requestInstallConfirmation(request);
    if (confirmation.status === 'approved') {
      return {
        kind: 'approved',
        ...(confirmation.decidedByUserId && { decidedByUserId: confirmation.decidedByUserId }),
      };
    }
    if (confirmation.status === 'declined') {
      return { kind: 'declined', reason: confirmation.reason ?? 'The update was not approved.' };
    }
    return {
      kind: 'pending',
      token: confirmation.token,
      approvalId: confirmation.approvalId,
      updates,
      ...(confirmation.reason ? { reason: confirmation.reason } : {}),
    };
  };

  return {
    authorize,
    gateResponse,
    confineProjectPath,
    updateDeps,
    batchNeedsApproval,
    askAboutAgentInstall,
    askAboutUpdates,
  };
}

/** The helpers {@link createRouteContext} builds. */
export type MarketplaceRouteContext = ReturnType<typeof createRouteContext>;
