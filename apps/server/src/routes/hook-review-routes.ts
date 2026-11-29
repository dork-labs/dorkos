/** Individual hook review history and person-only re-asks. */
import type { Hono, Context } from 'hono';
import { problem, validationProblem } from '@dorkos/http-kit';
import { INVALID_CURSOR_DETAIL, PageQuerySchema } from '@dorkos/shared/paging';
import { readQuery } from '../http/request-query.js';
import { encodePageCursor, openPageCursor } from '../lib/paging/keyset-page.js';
import type { DeclinedHookKey } from '../services/core/approvals/hook-reasks.js';
import type { ApiEnv } from '../http/api-chain.js';
import type { DecisionAuthorityResult } from '../services/core/approvals/decision-authority.js';
import type { ApprovalService } from '../services/core/approvals/approval-service.js';
import { scanHookRequests } from '../services/harness/project-with-consent.js';
import {
  createComputerAsks,
  hookProjectionBinding,
} from '../services/core/approvals/computer-asks/index.js';
import {
  describeHookProjection,
  HOOK_CARD_PRESENTATION,
  summariseHookProjection,
} from '../services/harness/hook-card.js';
import { followReaskedHookRow } from '../services/harness/ask-withheld-hooks.js';
import { projectAgainAfterYes } from '../services/harness/auto-project.js';

/** The list name the declined-hook cursors are bound to. */
const LIST = 'declined-hooks';

/** Register these alongside grant/deny, behind exactly their person check. */
export function registerHookReviewRoutes(
  router: Hono<ApiEnv>,
  approvals: ApprovalService,
  personOrRefuse: (
    c: Context<ApiEnv>
  ) => Response | Extract<DecisionAuthorityResult, { allowed: true }>,
  dorkHome?: string
): void {
  // A page at a time, newest decision first, cut in SQL (DOR-4982). Only a
  // person reads it, and every person sees the same rows: the cursor is plain.
  router.get('/declined-hooks', (c) => {
    const authority = personOrRefuse(c);
    if (authority instanceof Response) return authority;
    const query = PageQuerySchema.strict().safeParse(readQuery(c));
    if (!query.success) return validationProblem(c, query.error);
    const { cursor, limit } = query.data;
    let after: DeclinedHookKey | undefined;
    try {
      after = cursor === undefined ? undefined : openPageCursor(LIST, cursor, () => new Error());
    } catch {
      return problem(c, 'invalid_request', { detail: INVALID_CURSOR_DETAIL });
    }
    const page = approvals.declinedHooks({ ...(after && { after }), limit });
    const nextCursor = page.next ? encodePageCursor(LIST, page.next) : null;
    return c.json({ approvals: page.approvals, nextCursor });
  });
  router.post('/:id/ask-again', (c) => {
    const authority = personOrRefuse(c);
    if (authority instanceof Response) return authority;
    const id = c.req.param('id');
    const original = approvals.declinedHookRequest(id);
    if (!original || !dorkHome)
      return problem(c, 'conflict', {
        detail: 'This request can’t be asked again. Sync its folder.',
      });
    const request = scanHookRequests(original.projectPath, dorkHome).find(
      (candidate) => candidate.packageName === original.packageName
    );
    if (!request)
      return problem(c, 'conflict', {
        detail: 'This package no longer has hooks in this folder.',
      });
    const result = approvals.reaskHook(id, {
      ...hookProjectionBinding(request, true),
      summary: summariseHookProjection(request),
      detail: describeHookProjection(request),
      packageRequest: {
        kind: 'hooks',
        presentation: HOOK_CARD_PRESENTATION,
        request,
        options: { notInstalledByDorkos: true },
      },
      requestedBy: 'DorkOS',
    });
    if (typeof result === 'string')
      return problem(c, 'already_resolved', {
        detail: 'This request has already been asked again.',
      });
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
    return c.json({ ok: true, approvalId: result.approvalId });
  });
}
