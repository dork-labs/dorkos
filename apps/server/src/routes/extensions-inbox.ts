/**
 * The route an extension's own pages answer a decision through
 * (`api.answerDecision`, spec `flow-multiproject` §7.3, §11.3).
 *
 * | Route                                                 | Bar                  |
 * | ----------------------------------------------------- | -------------------- |
 * | `POST /api/extensions/:id/decisions/:decisionId/action` | `refuseIfNotAPerson` |
 *
 * What its pages read beside it, and the change to its project settings, are on the
 * capability mount (DOR-4978): `extensions.list_decisions`,
 * `extensions.get_project_settings` and `extensions.set_project_settings`.
 *
 * **Scoped to `:id`.** The client host fills `:id` with the calling
 * extension's own id, and the server answers only that extension's rows: a
 * decision raised by another extension is `404`. That stops mistakes and
 * keeps each extension's surface to its own rows; it is not a wall against a
 * hostile approved extension, which shares the page (invariant 9).
 *
 * **Attributed to the extension.** An answer here is recorded as
 * `resolved_by = 'extension'`, "answered in Flow", never as the person, and it
 * never carries a follow-up offer: only core's own UI can say a person
 * answered.
 *
 * @module routes/extensions-inbox
 */
import { holdRemoteExtensionAnswer } from './extension-decision-step-up.js';
import { grantsPower } from '../services/core/approvals/model/approval-answer-policy.js';
import type { StepUpCommitResult } from '../services/core/auth/step-up/step-up-holds.js';
import type { Hono } from 'hono';
import { DecisionActionRequestSchema } from '@dorkos/shared/extension-decision-schemas';
import { getExtensionInbox } from '../services/extensions/inbox/extension-inbox.js';
import { logger } from '../lib/logger.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { DECISION_BAR } from './extension-decisions.js';
import { answerOutcome, decisionRefusal } from './extension-decision-problems.js';
import { refusedNotAPerson } from './extensions-person-bar.js';

/** What a caller is told while the inbox is not up. */
const INBOX_NOT_READY = 'The inbox isn’t ready yet. Try again in a moment.';

/**
 * Mount the extension-scoped inbox route.
 *
 * @param router - The extensions router.
 * @param safeExtId - The id pattern the parent router validates against.
 */
export function registerExtensionInboxRoutes(router: Hono<ApiEnv>, safeExtId: RegExp): void {
  router.post('/:id/decisions/:decisionId/action', async (c) => {
    try {
      const { id, decisionId } = c.req.param();
      if (!safeExtId.test(id))
        return problem(c, 'invalid_request', { detail: 'Use a valid extension ID.' });
      const refused = refusedNotAPerson(c, DECISION_BAR);
      if (refused) return refused;
      const body = DecisionActionRequestSchema.safeParse(readJsonBody(c, { emptyAs: {} }));
      if (!body.success) {
        return validationProblem(c, body.error, {
          detail: 'Send an action, and keep notes under 2000 characters.',
        });
      }
      const inbox = getExtensionInbox();
      if (!inbox) return problem(c, 'temporarily_unavailable', { detail: INBOX_NOT_READY });
      const run = async (): Promise<StepUpCommitResult> => {
        const outcome = await inbox.answer(decisionId, body.data, {
          kind: 'extension',
          extensionId: id,
        });
        return outcome.ok ? { status: 200, body: outcome.response } : decisionRefusal(outcome);
      };
      if (grantsPower({ kind: body.data.action === 'reject' ? 'reject' : 'extension-answer' })) {
        const held = holdRemoteExtensionAnswer(
          c,
          { id: decisionId, kind: 'decision', inbox, copy: DECISION_BAR, extensionId: id },
          run
        );
        if (held) return held;
      }
      const outcome = await run();
      return answerOutcome(c, outcome);
    } catch (err) {
      logger.error('[Extensions] Failed to answer a decision from an extension page', err);
      return problem(c, 'internal_error', { detail: 'The answer wasn’t saved. Try again.' });
    }
  });
}
