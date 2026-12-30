/**
 * Asking a person again about one hook request they declined, behind `approvals.ask_again`. The
 * list of them is a capability too
 * (`services/core/approvals/doors/declined-hooks-capability.ts`).
 *
 * @module routes/approval-ask-again
 */
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';

import type { ApprovalService } from '../services/core/approvals/approval-service.js';
import {
  createComputerAsks,
  hookProjectionBinding,
} from '../services/core/approvals/computer-asks/index.js';
import { argumentsOf } from '../services/core/approvals/request-text/whole-request.js';
import { followReaskedHookRow } from '../services/harness/ask-withheld-hooks.js';
import { projectAgainAfterYes } from '../services/harness/auto-project.js';
import {
  describeHookProjection,
  HOOK_CARD_PRESENTATION,
  summariseHookProjection,
} from '../services/harness/hook-card.js';
import { scanHookRequests } from '../services/harness/project-with-consent.js';

/**
 * Raise a fresh card for one declined hook request, rebuilt from what its folder holds now.
 *
 * @param approvals - The approval service.
 * @param id - The declined approval.
 * @param dorkHome - The data folder; without one nothing can be rebuilt.
 * @returns The new approval's id, or why nothing was asked.
 */
export function askAgainAboutHook(
  approvals: ApprovalService,
  id: string,
  dorkHome: string | undefined
): string | Problem {
  const original = approvals.declinedHookRequest(id);
  if (!original || !dorkHome) {
    return problemBody('conflict', {
      detail: 'This request can’t be asked again. Sync its folder.',
    });
  }
  const request = scanHookRequests(original.projectPath, dorkHome).find(
    (candidate) => candidate.packageName === original.packageName
  );
  if (!request) {
    return problemBody('conflict', {
      detail: 'This package no longer has hooks in this folder.',
    });
  }
  const result = approvals.reaskHook(id, {
    ...hookProjectionBinding(request, true),
    summary: summariseHookProjection(request),
    detail: describeHookProjection(request),
    wholeRequest: { arguments: argumentsOf(request) },
    packageRequest: {
      kind: 'hooks',
      presentation: HOOK_CARD_PRESENTATION,
      request,
      options: { notInstalledByDorkos: true },
    },
    requestedBy: 'DorkOS',
  });
  if (typeof result === 'string') {
    return problemBody('already_resolved', {
      detail: 'This request has already been asked again.',
    });
  }
  followReaskedHookRow(request, {
    projectPath: request.projectPath,
    asks: createComputerAsks(approvals),
    dorkHome,
    reproject: () =>
      projectAgainAfterYes(
        { projectPath: request.projectPath, packageName: request.packageName, action: 'install' },
        dorkHome
      ),
  });
  return result.approvalId;
}
