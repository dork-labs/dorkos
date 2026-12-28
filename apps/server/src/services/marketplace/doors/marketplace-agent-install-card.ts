/**
 * What an install that no person confirmed waits for: the card `marketplace_install` raises,
 * bound to the package, what it runs and its staged files, and saying who asked, the version and
 * where it comes from (DOR-2306, DOR-2325).
 *
 * @module services/marketplace/doors/marketplace-agent-install-card
 */
import type { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { PackageType } from '@dorkos/marketplace';
import { disclosesAnything, type DisclosedEffects } from '@dorkos/shared/marketplace-schemas';

import type { AgentIdentity } from '../../core/agent-identity/index.js';
import { WITHDRAW_PENDING_HINT } from '../../../lib/approvals/withdraw-hint.js';
import type { ConfirmationRequest } from '../../marketplace-mcp/confirmation-provider.js';
import type { MarketplaceMcpDeps } from '../../marketplace-mcp/marketplace-mcp-tools.js';
import {
  activationEffectsOf,
  globalPackageExists,
  GLOBALLY_ACTIVATED_TYPES,
  type ApprovedPackage,
} from '../consent/global-plugin-consent.js';
import { computeTargetDir } from '../flows/install-agent.js';
import { packageContentHash } from '../lib/content-hash.js';
import { disclosedEffectsOf } from '../preview/disclosed-effects.js';
import type { InstallRequest } from '../types.js';
import type { InstallCardSchema } from './marketplace-package-schemas.js';
import { writeRefusal } from './marketplace-write-refusals.js';

/** One install to ask about. */
export interface AgentInstallAsk {
  /** The request, its project at the canonical path. */
  readonly request: Pick<
    InstallRequest,
    'name' | 'marketplace' | 'source' | 'force' | 'yes' | 'projectPath'
  >;
  /** The token of a card raised earlier. */
  readonly token: string | undefined;
  /** The agent asking, when one is. */
  readonly identity: AgentIdentity | undefined;
  /** Ask even about an install an agent makes without a card: nobody was proven to be calling. */
  readonly everyTime: boolean;
}

/** What the install is held to: always the previewed files and type (DOR-2325). */
interface HeldTo {
  readonly contentHash: string;
  readonly packageType: PackageType;
}

/**
 * What the ask came to: the install may go on, held to what was previewed and with the person's
 * approval when a card was granted (`unasked` for a project install no card covers), or the card
 * it waits on.
 */
export type AgentInstallAnswer =
  | { readonly waiting: z.infer<typeof InstallCardSchema> }
  | (HeldTo &
      (
        | { readonly unasked: true }
        | { readonly previewed: DisclosedEffects | undefined; readonly approved?: ApprovedPackage }
      ));

/**
 * Preview an install and ask a person about it:
 *
 * - an agent package, always, wherever the call was scoped: it lands in `agents/<name>/`, whose
 *   sessions run its skills (DOR-2325); the card names that folder and binds it, and the install
 *   is held to the files the card showed;
 * - a global install that runs anything on its own or replaces a global package (DOR-2306);
 * - any other, when `everyTime` is set.
 *
 * A project install of any other type is not asked about here: its hooks are gated when
 * projected.
 *
 * @param market - The marketplace's services.
 * @param ask - The install.
 * @throws The `declined` refusal when a person said no or the card ended.
 */
export async function askAboutAgentInstall(
  { installer, dorkHome, confirmationProvider }: MarketplaceMcpDeps,
  { request, token, identity, everyTime }: AgentInstallAsk
): Promise<AgentInstallAnswer> {
  const global = request.projectPath === undefined;
  const staged = await installer.preview(request);
  const previewed = disclosedEffectsOf(staged.preview) ?? undefined;
  // What the install is held to, asked about or not (DOR-2325).
  const contentHash = await packageContentHash(staged.packagePath);
  const packageType = staged.manifest.type;
  const agentPackage = packageType === 'agent';
  let inEverySession = false;
  if (!agentPackage) {
    if (global && GLOBALLY_ACTIVATED_TYPES.has(packageType)) {
      const replaces = await globalPackageExists(dorkHome, staged.manifest.name);
      inEverySession = replaces || disclosesAnything(activationEffectsOf(previewed ?? null));
    }
    if (!inEverySession && !everyTime) {
      return global
        ? { previewed, contentHash, packageType }
        : { unasked: true, contentHash, packageType };
    }
  }

  const source = request.source ?? request.marketplace;
  const confirmation: ConfirmationRequest = {
    packageName: request.name,
    ...(request.marketplace !== undefined && { marketplace: request.marketplace }),
    operation: 'install',
    preview: staged.preview,
    contentHash,
    // Where an agent package lands is bound, not only shown: its folder is
    // where the new agent's sessions run.
    ...(agentPackage
      ? {
          packageType: 'agent',
          projectPath: computeTargetDir(dorkHome, staged.manifest, request.projectPath),
        }
      : request.projectPath !== undefined && { projectPath: request.projectPath }),
    origin: {
      version: staged.manifest.version,
      ...(source !== undefined && { source }),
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
    const why = agentPackage
      ? 'it adds an agent whose sessions run what the package brings. '
      : inEverySession
        ? 'it runs things on its own in every session, or replaces a package that does. '
        : `it adds what the package brings to this ${global ? 'computer' : 'project'}. `;
    return {
      waiting: {
        status: 'requires_confirmation',
        confirmationToken: answer.token,
        approvalId: answer.approvalId,
        preview: staged.preview,
        message:
          `${answer.reason ? `${answer.reason} ` : ''}A person must approve this install in ` +
          `DorkOS first: ${why}Send the same request again with this confirmationToken once ` +
          `they have. ${WITHDRAW_PENDING_HINT}`,
      },
    };
  }
  if (answer.status === 'declined') {
    throw writeRefusal(
      problemBody('declined', {
        detail: 'A person said no, or the approval ended. Nothing was installed.',
      })
    );
  }
  return {
    previewed,
    approved: { disclosed: previewed ?? null, contentHash },
    contentHash,
    packageType,
  };
}
