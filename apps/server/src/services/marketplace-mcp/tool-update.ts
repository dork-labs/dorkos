/**
 * `marketplace_update` MCP tool — says which installed packages have a newer
 * version, and, with `apply: true` and a person's approval, reinstalls them.
 *
 * It opens the same all-packages door as `GET` / `POST /api/marketplace/updates`
 * (`services/marketplace/flows/update-installed.ts`): one scan, the same
 * `names` / `installPaths` selection, every reinstall in its installation's own
 * scope, a linked install never touched, and one `onPluginsChanged` per
 * reinstall that landed. Only the permission step is this surface's own.
 *
 * ## The permission step
 *
 * An apply puts new code on the machine — hook commands, scheduled jobs, and MCP
 * servers that start in every session a global plugin loads in — so it is gated
 * like `marketplace_install`, and bound the way an install's approval is
 * (DOR-647). The apply first checks, exactly as the advisory form does, and
 * stages every stale installation's new version
 * (`applyApprovedUpdates` in `flows/update-installed.ts`). One card then lists
 * every installation that would change: where it is, its old and new version,
 * and everything the new version would run, in full. The approval binds each
 * installation by its path together with that disclosure, so it cannot be
 * stretched over another installation or a version that runs something else.
 * The retry recomputes all of it and asks again, with the reason, if anything
 * moved; and each reinstall is then held to what was approved, so a commit that
 * lands between the yes and the install is refused for that installation before
 * anything is removed. A list too long to show in full is refused, never cut.
 *
 * The advisory form asks nobody and changes nothing installed.
 *
 * @module services/marketplace-mcp/tool-update
 */
import { z } from 'zod';
import type { AuditActor } from '@dorkos/shared/audit-schemas';

import { BoundaryError, validateBoundary } from '../../lib/boundary.js';
import {
  applyApprovedUpdates,
  checkInstalledUpdates,
  applyApprovedRevert,
  personWhoDecided,
  recordUpdateCardStep,
  RevertRefusedError,
  type ApprovableUpdate,
  type InstalledUpdatesDeps,
} from '../marketplace/flows/update-installed.js';

import type { ConfirmationResult } from '@dorkos/shared/confirmation';
import type {
  ConfirmationRequest,
  MarketplaceConfirmationContext,
} from './confirmation-provider.js';
import { WITHDRAW_PENDING_HINT } from '../../lib/approvals/withdraw-hint.js';
import type { MarketplaceMcpDeps } from './marketplace-mcp-tools.js';
import { toolErrorText, toolProblem } from './tool-errors.js';

/**
 * Zod input schema for `marketplace_update`. Exported as a property bag (not a
 * `z.object`) to match the `server.tool(name, description, schema, handler)`
 * shape used by `@modelcontextprotocol/sdk`. The selector mirrors the body of
 * `POST /api/marketplace/updates`, so both surfaces refuse the same inputs.
 */
export const UpdateInputSchema = {
  names: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe('Only these packages, in every place each is installed (default: every package)'),
  installPaths: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe(
      'Only these installations, by the installPath a check reported. Use it to update one ' +
        'copy of a package installed in several places.'
    ),
  projectPath: z
    .string()
    .optional()
    .describe(
      "Look at this project's packages (and the global ones it uses) instead of every place"
    ),
  apply: z
    .boolean()
    .optional()
    .describe('Reinstall every selected package that has a newer version (default: only check)'),
  revert: z
    .boolean()
    .optional()
    .describe(
      'Undo the last update a person approved for ONE installation (give exactly one ' +
        'installPaths entry): reinstall the version it replaced, after one card the person ' +
        'approves. There is no undo of an undo; after it, update again as usual.'
    ),
  confirmationToken: z
    .string()
    .optional()
    .describe(
      'Token returned from a previous apply call where status was requires_confirmation. ' +
        'Re-call with the same arguments and this token after the user has approved.'
    ),
};

/** Argument shape derived from {@link UpdateInputSchema}. */
export interface UpdateToolArgs {
  names?: string[];
  installPaths?: string[];
  projectPath?: string;
  apply?: boolean;
  revert?: boolean;
  confirmationToken?: string;
}

/**
 * Wrap a JSON-serializable payload in the MCP `text` content block shape used
 * by every handler in this directory, marking failures with `isError`.
 */
function jsonContent(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    ...(isError && { isError: true }),
  };
}

/**
 * Wrap an error with a structured `code` so an MCP client can branch on the
 * failure mode without matching the message. `extras` carry error-specific
 * fields.
 */
function errorContent(err: unknown, code: string, extras: Record<string, unknown> = {}) {
  return jsonContent({ error: toolErrorText(err), code, ...extras }, true);
}

/** The MCP response a refused batch answers with. */
type ToolResponse = ReturnType<typeof jsonContent>;

/**
 * Build the `marketplace_update` handler bound to the supplied dependencies.
 *
 * @param deps - Marketplace MCP dependency bundle (reads `dorkHome`,
 *   `updateFlow`, `listAgentScopes`, `confirmationProvider`, `onPluginsChanged`
 *   and `logger`).
 * @returns An MCP tool handler accepting {@link UpdateToolArgs} and an optional
 *   caller context.
 */
export function createUpdateHandler(deps: MarketplaceMcpDeps) {
  // The door's notifier, made total: the reinstall has already landed when it
  // fires, so a listener that throws is logged and the update still reported
  // as what it is — the same rule `marketplace_install` follows (DOR-2057).
  const door: InstalledUpdatesDeps = {
    dorkHome: deps.dorkHome,
    updateFlow: deps.updateFlow,
    listAgentScopes: deps.listAgentScopes,
    onPluginsChanged: (ctx) => {
      try {
        deps.onPluginsChanged(ctx);
      } catch (err) {
        deps.logger.warn('[marketplace_update] post-update notification failed', {
          packageName: ctx.packageName,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };

  return async (args: UpdateToolArgs, context?: MarketplaceConfirmationContext) => {
    // Confine `projectPath` before anything is scanned. The canonical path is
    // what the scan and every reinstall use; the caller's own spelling is what
    // the approval binds to and the refresh names (DOR-711), as with install.
    let projectPath: string | undefined;
    if (args.projectPath !== undefined) {
      try {
        projectPath = await validateBoundary(args.projectPath);
      } catch (err) {
        if (err instanceof BoundaryError) {
          return errorContent(
            'That project is outside the folders DorkOS may use.',
            'OUTSIDE_BOUNDARY'
          );
        }
        throw err;
      }
    }
    const selector = { names: args.names, installPaths: args.installPaths };

    try {
      if (args.revert) return await revertOne(deps, door, args, projectPath, context);
      if (!args.apply) {
        const result = await checkInstalledUpdates(door, projectPath, selector);
        return jsonContent({ status: 'checked', ...result });
      }

      // Set only by a person's yes on this call's card, never by `preApproved`.
      let approvedBy: AuditActor | undefined;
      const outcome = await applyApprovedUpdates<ToolResponse>(
        door,
        {
          projectPath,
          callerProjectPath: args.projectPath,
          ...selector,
          approvedBy: () => approvedBy,
        },
        (updates) => confirmBatch(deps, args, updates, context, (by) => (approvedBy = by)),
        // After each reinstall landed, when the installed copy is what the card showed.
        settleConsent(deps, context)
      );
      if ('refused' in outcome) return outcome.refused;
      // Nothing was stale, or nothing stale could be shown and approved: say so,
      // rather than answer `applied` for a call that changed nothing.
      const ran = outcome.result.checks.some((c) => c.applied || c.applyError);
      return jsonContent(
        ran
          ? { status: 'applied', ...outcome.result }
          : {
              status: 'nothing-to-update',
              message:
                "Nothing was updated: no selected package has a newer version that can be approved here. Each check's status and note says why.",
              ...outcome.result,
            }
      );
    } catch (err) {
      // Some selected packages aren't installed: the problem names them.
      const problem = toolProblem(err);
      const { packageNames, installPaths }: Record<string, unknown> = problem;
      if (Array.isArray(packageNames)) {
        return errorContent(problem, 'NOT_INSTALLED', { packageNames, installPaths });
      }
      return errorContent(problem, 'UPDATE_FAILED');
    }
  };
}

/**
 * Record a person's yes on the card for each reinstall that landed, so a
 * global package loads into sessions without a second card (DOR-2306). Never
 * for `preApproved`, where nobody was shown anything.
 */
function settleConsent(deps: MarketplaceMcpDeps, context?: MarketplaceConfirmationContext) {
  return async (landed: ApprovableUpdate[]) => {
    for (const update of landed) {
      await deps.consent.settle(
        { installPath: update.installPath, type: update.type, global: update.scope === 'global' },
        context?.preApproved
          ? undefined
          : { disclosed: update.disclosed, contentHash: update.contentHash }
      );
    }
  };
}

/**
 * `marketplace_update` with `revert: true` (DOR-4852): undo one installation's
 * last approved update, after the same card an update raises.
 */
async function revertOne(
  deps: MarketplaceMcpDeps,
  door: InstalledUpdatesDeps,
  args: UpdateToolArgs,
  projectPath: string | undefined,
  context: MarketplaceConfirmationContext | undefined
): Promise<ToolResponse> {
  const installPath = args.installPaths?.length === 1 ? args.installPaths[0] : undefined;
  if (installPath === undefined) {
    return errorContent(
      'Undo one installation at a time: give exactly one installPaths entry, from a check.',
      'REVERT_NEEDS_ONE_INSTALLATION'
    );
  }
  try {
    let approvedBy: AuditActor | undefined;
    const outcome = await applyApprovedRevert<ToolResponse>(
      { ...door, installer: deps.installer },
      {
        projectPath,
        callerProjectPath: args.projectPath,
        installPath,
        approvedBy: () => approvedBy,
      },
      (updates) => confirmBatch(deps, args, updates, context, (by) => (approvedBy = by)),
      settleConsent(deps, context)
    );
    if ('refused' in outcome) return outcome.refused;
    return jsonContent({
      status: outcome.result.ok ? 'reverted' : 'revert-failed',
      result: outcome.result,
    });
  } catch (err) {
    if (err instanceof RevertRefusedError) return errorContent(err, 'REVERT_REFUSED');
    throw err;
  }
}

/**
 * The audit row a card's answer leaves (DOR-4852): a new card is shown (a
 * stale token's replacement too), a yes is approved, a person's no is
 * declined, and anything DorkOS refused before a person decided is refused.
 * A token still waiting records nothing more.
 *
 * @param confirmation - What the confirmation provider answered.
 * @param withToken - Whether the call brought a token from an earlier card.
 * @param updates - The updates the card is for.
 * @param outsideWords - Whether the asking turn read outside words.
 * @internal Exported for testing.
 */
export function recordCardOutcome(
  confirmation: ConfirmationResult,
  withToken: boolean,
  updates: readonly ApprovableUpdate[],
  outsideWords: boolean
): void {
  if (confirmation.status === 'pending') {
    if (withToken && !confirmation.reason) return;
    // A replacement card is new bytes asked about: staged, then shown.
    if (withToken) recordUpdateCardStep('staged', updates, { outsideWords });
    recordUpdateCardStep('shown', updates, { outsideWords, approvalId: confirmation.approvalId });
    return;
  }
  if (confirmation.status === 'approved') {
    recordUpdateCardStep('approved', updates, { outsideWords });
    return;
  }
  const step = confirmation.by === 'person' ? 'declined' : 'refused';
  const reason = confirmation.reason;
  recordUpdateCardStep(step, updates, { outsideWords, ...(reason && { reason }) });
}

/**
 * Ask a person about one batch of reinstalls, or resolve the token they were
 * asked with. Returns `undefined` when the batch may run, else the response
 * that ends the call with nothing run. `onPersonYes` hears who said yes on
 * the card, and only that: a `preApproved` call shows no card.
 *
 * @internal
 */
async function confirmBatch(
  deps: MarketplaceMcpDeps,
  args: UpdateToolArgs,
  updates: ApprovableUpdate[],
  context: MarketplaceConfirmationContext | undefined,
  onPersonYes: (approvedBy: AuditActor) => void
): Promise<ToolResponse | undefined> {
  // Only the verified person calling directly skips the content card. A
  // generic upstream permission approval does not cover staged package files.
  if (context?.preApproved) return undefined;

  const req: ConfirmationRequest = {
    packageName: [...new Set(updates.map((u) => u.packageName))].join(', '),
    operation: 'update',
    updates,
    ...(context?.requestedBy ? { requestedBy: context.requestedBy } : {}),
    ...(context?.requestedByPath ? { requestedByPath: context.requestedByPath } : {}),
    ...(context?.outsideWords ? { outsideWords: true } : {}),
  };
  const outsideWords = context?.outsideWords === true;
  if (!args.confirmationToken) recordUpdateCardStep('staged', updates, { outsideWords });
  const confirmation = args.confirmationToken
    ? await deps.confirmationProvider.resolveToken(args.confirmationToken, req)
    : await deps.confirmationProvider.requestInstallConfirmation(req);
  recordCardOutcome(confirmation, Boolean(args.confirmationToken), updates, outsideWords);

  if (confirmation.status === 'pending') {
    return jsonContent({
      status: 'requires_confirmation',
      confirmationToken: confirmation.token,
      approvalId: confirmation.approvalId,
      updates,
      // A `reason` means this card replaced an approval that no longer covered
      // the batch; see the same branch in `tool-install.ts`.
      message: `${confirmation.reason ? `${confirmation.reason} ` : ''}User must confirm these updates before anything is reinstalled. Re-call this tool with the same arguments and the confirmationToken once the user has approved. ${WITHDRAW_PENDING_HINT}`,
    });
  }
  if (confirmation.status === 'declined') {
    return jsonContent({
      status: 'declined',
      reason: confirmation.reason ?? 'User declined the update',
    });
  }
  onPersonYes(personWhoDecided(confirmation.decidedByUserId));
  return undefined;
}
