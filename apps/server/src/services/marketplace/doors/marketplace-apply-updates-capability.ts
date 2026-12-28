/**
 * Applying updates on `POST /api/marketplace/updates`, as the capability the mount serves
 * (DOR-4978), with the body, answers and refusals the hand route had: it reinstalls exactly the
 * installations a caller was shown, each held to the version and the disclosure they saw
 * (DOR-2306).
 *
 * ## A person and an agent get different answers (`callerSplit`)
 *
 * Every reinstall is first decided as `marketplace.install`, one per package and scope. When several
 * would ask, one permission card names them all (`marketplace-update-batch-card.ts`). Then an agent
 * waits on the card `marketplace_update` raises, and a person on
 * "Confirm it's you" (DOR-4355). Both are bound to the targets as shown: the server recomputes
 * them when it asks and again before it changes anything.
 *
 * ## The one held write that may answer a person unasked
 *
 * When nothing named is out of date there is nothing to reinstall, so there is nothing to confirm.
 * The hold's `when` finds that out, and an unconfirmed person's call can only report: should an
 * update appear in between, it is refused, never applied.
 *
 * @module services/marketplace/doors/marketplace-apply-updates-capability
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';

import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { WITHDRAW_PENDING_HINT } from '../../../lib/approvals/withdraw-hint.js';
import type { ConfirmationRequest } from '../../marketplace-mcp/confirmation-provider.js';
import {
  applyApprovedUpdates,
  checkInstalledUpdates,
  personWhoDecided,
  reinstallInputsFor,
  scanUpdateView,
  updatesNotAsShown,
  type ApprovableUpdate,
  type ReinstallGateInput,
} from '../flows/update-installed.js';
import { selectInstallations } from '../flows/update-selection.js';
import type { InstallationUpdatesResult } from '../flows/update-types.js';
import { DisclosedEffectsSchema } from '../preview/disclosed-effects.js';
import { confinedProject } from './marketplace-confined-project.js';
import { InstallationUpdatesResultSchema, UpdateCardSchema } from './marketplace-door-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { updateBatchCard } from './marketplace-update-batch-card.js';
import { orWriteRefusal, WRITE_REFUSALS, writeRefusal } from './marketplace-write-refusals.js';

const ApplyUpdatesInputSchema = z
  .object({
    // The literal `true`: an empty or advisory call must never be the one that reinstalls.
    apply: z.literal(true),
    projectPath: z.string().optional(),
    targets: z
      .array(
        z.object({
          installPath: z.string().min(1),
          latestVersion: z.string(),
          disclosed: DisclosedEffectsSchema.nullable(),
          contentHash: z.string().min(1),
        })
      )
      .min(1)
      .describe('Each installation exactly as a check reported it, sent back untouched.'),
    confirmationToken: z
      .string()
      .min(1)
      .optional()
      .describe("The token an agent's earlier 202 carried, once a person approved."),
  })
  // Strict, so the retired `names` and `installPaths` selectors are refused, not ignored.
  .strict();

type ApplyUpdatesInput = z.infer<typeof ApplyUpdatesInputSchema>;

/** The failure's log line, as the hand route wrote it. */
const WHAT_FAILED = 'apply updates';

/** Which installations a call names, and its project in both spellings. */
async function selectionOf({ projectPath, targets }: ApplyUpdatesInput) {
  return {
    projectPath: await confinedProject(projectPath),
    callerProjectPath: projectPath,
    installPaths: targets.map((target) => target.installPath),
  };
}

/** The reinstalls a call would make, as `marketplace.install` is decided for each. */
async function reinstallsOf(deps: CapabilityDeps, input: ApplyUpdatesInput) {
  const selection = await selectionOf(input);
  const inView = await scanUpdateView(marketplaceOf(deps), selection.projectPath);
  return reinstallInputsFor(selectInstallations(inView, selection), selection);
}

/** The refusal of an apply whose updates are not what the caller was shown. */
function movedOn(changed: ApprovableUpdate[]) {
  return writeRefusal(
    problemBody('precondition_failed', {
      detail: 'Nothing was changed. A newer version arrived. Check again and review it.',
      extensions: { changed },
    })
  );
}

/**
 * Check what a call would reinstall, changing nothing.
 *
 * @returns The checks when nothing is out of date, or `undefined` when something would be
 *   reinstalled exactly as shown.
 * @throws The 412 when any of it is not as shown.
 */
async function nothingToApply(
  deps: CapabilityDeps,
  input: ApplyUpdatesInput
): Promise<InstallationUpdatesResult | undefined> {
  const outcome = await applyApprovedUpdates(
    marketplaceOf(deps),
    await selectionOf(input),
    async (updates) => {
      const changed = updatesNotAsShown(updates, input.targets);
      if (changed.length > 0) throw movedOn(changed);
      return 'as-shown' as const;
    }
  );
  return 'result' in outcome ? outcome.result : undefined;
}

/** The one permission card for several reinstalls, raised only while each is as shown. */
function batchCard(
  deps: CapabilityDeps,
  input: ApplyUpdatesInput,
  reinstalls: readonly ReinstallGateInput[]
) {
  return orWriteRefusal(WHAT_FAILED, async () => {
    await nothingToApply(deps, input);
    const selection = await selectionOf(input);
    const { checks } = await checkInstalledUpdates(
      marketplaceOf(deps),
      selection.projectPath,
      selection
    );
    return updateBatchCard(reinstalls, checks, selection);
  });
}

/** The card an agent's apply waits on, as the answer sends it. */
type UpdateCard = z.infer<typeof UpdateCardSchema>;

/**
 * Ask a person about an agent's updates, or resolve the card they were asked with: the same
 * confirmation `marketplace_update` raises, over the same provider, so a card and its binding
 * mean one thing on both surfaces.
 *
 * @returns The card it waits on, or the person's yes with the account that gave it.
 */
async function askAboutUpdates(
  deps: CapabilityDeps,
  updates: ApprovableUpdate[],
  { confirmationToken: token }: ApplyUpdatesInput,
  { identity }: CapabilityHandlerContext
): Promise<{ waiting: UpdateCard } | { decidedByUserId?: string }> {
  const { confirmationProvider } = marketplaceOf(deps);
  const request: ConfirmationRequest = {
    packageName: [...new Set(updates.map((update) => update.packageName))].join(', '),
    operation: 'update',
    updates,
    ...(identity && {
      requestedBy: identity.displayName || identity.agentPath,
      requestedByPath: identity.agentPath,
    }),
  };
  const answer = token
    ? await confirmationProvider.resolveToken(token, request)
    : await confirmationProvider.requestInstallConfirmation(request);
  if (answer.status === 'approved') {
    return answer.decidedByUserId ? { decidedByUserId: answer.decidedByUserId } : {};
  }
  if (answer.status === 'declined') {
    throw writeRefusal(
      problemBody('declined', {
        detail: 'A person said no, or the approval ended. Nothing was updated.',
      })
    );
  }
  return {
    waiting: {
      status: 'requires_confirmation',
      confirmationToken: answer.token,
      approvalId: answer.approvalId,
      updates,
      message:
        `${answer.reason ? `${answer.reason} ` : ''}A person must approve these updates in ` +
        'DorkOS before anything is reinstalled. Send the same request again with this ' +
        `confirmationToken once they have. ${WITHDRAW_PENDING_HINT}`,
    },
  };
}

/** `marketplace.apply_updates`: reinstall exactly the installations a caller was shown. */
export const marketplaceApplyUpdatesCapability = defineCapability({
  id: 'marketplace.apply_updates',
  title: 'Update exactly the installations a person was shown',
  description:
    'Reinstalls each target whose check is `update-available`, in the scope it was found in, one ' +
    'at a time. Each target carries what its check reported, sent back untouched: the server ' +
    'recomputes it, and if any moved nothing is reinstalled (412 `precondition_failed`); each ' +
    "reinstall is then held to it. A person confirms it's them first (`428`), unless nothing is " +
    'out of date. An agent waits for a person to approve the card (`202 requires_confirmation`), ' +
    'then sends the same call with its `confirmationToken`. A failed reinstall is reported on ' +
    'its installation as `applyError` and the rest carry on.',
  tier: 'act',
  area: null,
  areaNote: 'each reinstall is decided as `marketplace.install`, whose permission area it keeps',
  input: ApplyUpdatesInputSchema,
  output: z.union([InstallationUpdatesResultSchema, UpdateCardSchema]),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/updates',
      stability: 'stable',
      precheck: 'marketplace',
      successes: [200, 202],
      stepUp: { kind: 'setting', subject: 'which code runs here' },
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: a body that fails its checks, or more updates than one approval can name.',
      ...WRITE_REFUSALS,
    },
    403: {
      description:
        '`declined` (a person said no), `outside_boundary`, or the permission check’s refusal.',
    },
    404: {
      description:
        '`not_found`: a target is not installed in view (`packageNames`, `installPaths`).',
    },
    409: { description: '`conflict`: something else is in the way.' },
    412: {
      description:
        '`precondition_failed`: a new version, or what it runs, is not what was shown ' +
        '(`changed`); nothing ran.',
    },
    500: { description: '`internal_error`: the updates could not be applied.' },
    502: { description: "`upstream_unavailable`: a package's repository did not answer." },
  },
  callerSplit: {
    person: 'held',
    gateAs: (deps, input) =>
      orWriteRefusal(WHAT_FAILED, async () => {
        await confinedProject(input.projectPath);
        const inputs = await reinstallsOf(deps, input);
        const id = 'marketplace.install';
        // One call carries one approval, so several reinstalls are asked about together.
        return inputs.length > 1
          ? { id, inputs, card: () => batchCard(deps, input, inputs) }
          : inputs.map((reinstall) => ({ id, input: reinstall }));
      }),
  },
  stepUpHold: {
    action: 'marketplace.install',
    // Checked against what was shown before anyone is asked, and nothing to reinstall asks nobody.
    when: (input, deps) =>
      orWriteRefusal(WHAT_FAILED, async () => (await nothingToApply(deps, input)) === undefined),
    statement: (deps, input) =>
      orWriteRefusal(WHAT_FAILED, async () => {
        const names = [...new Set((await reinstallsOf(deps, input)).map(({ name }) => name))];
        return {
          target: names.join(', '),
          input: { ...(await selectionOf(input)), targets: input.targets },
          reason:
            names.length === 1
              ? `Update ${names[0]}, which can run new code here.`
              : `Update ${names.length} packages, which can run new code here.`,
        };
      }),
  },
  invoke: (deps, input, context) =>
    orWriteRefusal(WHAT_FAILED, async () => {
      const { callerSplit: split } = context;
      const person = split?.side === 'person';
      if (person && !context.personConfirmedIt) {
        // Nothing was out of date a moment ago. If something is now, it was never confirmed.
        const checked = await nothingToApply(deps, input);
        if (checked === undefined) throw movedOn([]);
        return checked;
      }
      const market = marketplaceOf(deps);
      // A person said yes on the update card: the person in the app, or the one who answered an
      // agent's card. Only then do mini apps stay approved through the update (DOR-5660).
      let approvedBy = person ? personWhoDecided() : undefined;
      const outcome = await applyApprovedUpdates<UpdateCard>(
        market,
        {
          ...(await selectionOf(input)),
          ownerConfirmedTargets: person && !split.noOwner ? input.targets : undefined,
          approvedBy: () => approvedBy,
        },
        async (updates) => {
          // What would be reinstalled now must be exactly what was shown: another version, or one
          // that runs anything else, stops the whole apply before anything is removed.
          const changed = updatesNotAsShown(updates, input.targets);
          if (changed.length > 0) throw movedOn(changed);
          if (person) return undefined;
          // An agent can read any disclosure the app can, so sending one back proves nothing
          // about a person having looked.
          const answer = await askAboutUpdates(deps, updates, input, context);
          if ('waiting' in answer) return answer.waiting;
          approvedBy = personWhoDecided(answer.decidedByUserId);
          return undefined;
        },
        // Only what landed, and only now that it has (DOR-2306): each is recorded as approved
        // when its installed copy is what was shown.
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
      if ('refused' in outcome) {
        context.httpAnswer?.status(202);
        return outcome.refused;
      }
      // The answer is the record of what changed: each installation's `applied` or `applyError`.
      return outcome.result;
    }),
});
