/**
 * The permission card for one call that updates several packages (DOR-4978): it names each
 * installation and its versions, and the yes covers exactly those. What the new versions run is
 * the update card's to show, which comes after it.
 *
 * Every version, hash and path is from the server's own check, never from the targets a caller sent
 * back, not even beside an installation that has no update due. The one thing kept in the caller's
 * words is how it spelled the project it named, which the boundary has already checked.
 *
 * @module services/marketplace/doors/marketplace-update-batch-card
 */
import { problemBody } from '@dorkos/http-kit';
import { APPROVAL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';

import {
  callerSpelling,
  type ReinstallGateInput,
  type RequestedProject,
} from '../flows/update-installed.js';
import type { InstallationUpdateCheck } from '../flows/update-types.js';
import { installationWords, whole } from '../preview/extension-disclosure.js';
import { writeRefusal } from './marketplace-write-refusals.js';

/** Whether a check found an update an apply would make. */
const isDue = (check: InstallationUpdateCheck): boolean => check.status === 'update-available';

/** What the update would do to one installation. */
function whatChanges(check: InstallationUpdateCheck): string {
  const installed = whole(check.installedVersion);
  if (isDue(check)) return `${installed} → ${whole(check.latestVersion)}`;
  if (check.status === 'unknown') return `${installed}, couldn’t be checked, so nothing changes`;
  if (check.needsDorkosVersion !== undefined) {
    return `${installed}, needs DorkOS ${whole(check.needsDorkosVersion)} to update, so nothing changes`;
  }
  return `already ${installed}, nothing to do`;
}

/**
 * Build the card for a batch of updates.
 *
 * @param reinstalls - The reinstalls the call is decided as, one per package and scope.
 * @param found - What the server's check says about each installation the call names.
 * @param requested - The project the call named, in both spellings.
 * @returns The card's sentence and detail, and what a yes to it is bound to.
 * @throws A refusal when the list is too long for a card. It is never cut.
 */
export function updateBatchCard(
  reinstalls: readonly ReinstallGateInput[],
  found: readonly InstallationUpdateCheck[],
  requested: RequestedProject
): { sentence: string; detail: string; bound: unknown } {
  const checks = [...found].sort((a, b) => a.installPath.localeCompare(b.installPath));
  const rows = checks.map((check) => {
    const projectPath = callerSpelling(check.agentPath, requested);
    const which = installationWords({
      packageName: check.packageName,
      type: check.type,
      scope: check.scope,
      ...(projectPath !== undefined && { projectPath }),
      ...(check.agentName !== undefined && { agentName: check.agentName }),
    });
    return `${which}: ${whatChanges(check)}\n  at ${whole(check.installPath)}`;
  });
  const next = checks.some(isDue) ? ['', 'DorkOS will show you what’s in them next.'] : [];
  const detail = [...rows, ...next].join('\n');
  if (detail.length > APPROVAL_DETAIL_MAX_LENGTH) {
    throw writeRefusal(
      problemBody('invalid_request', {
        detail: 'Too many updates for one approval. Send fewer.',
      })
    );
  }
  return {
    sentence: `wants to update ${checks.length} packages`,
    detail,
    bound: {
      reinstalls,
      targets: checks.map((check) => ({
        packageName: check.packageName,
        installPath: check.installPath,
        status: check.status,
        installedVersion: check.installedVersion,
        latestVersion: check.latestVersion,
        disclosed: check.disclosed ?? null,
        contentHash: check.contentHash ?? null,
      })),
    },
  };
}
