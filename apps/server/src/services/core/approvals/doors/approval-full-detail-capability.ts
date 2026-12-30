/**
 * The request text behind a waiting card, as the capability the mount serves on
 * `GET /api/approvals/{id}/full-detail` (DOR-4978).
 *
 * A Marketplace card's text (DOR-3070) is open like the list of waiting cards:
 * it is the package's own text, kept as written. Every other
 * card's text holds all of the call's arguments, so it is the person's: it
 * answers only a request no agent makes (`context.request.notAnAgentCaller`),
 * the rule a card's people-only detail follows (`approval-pending-capability.ts`).
 * Any other caller gets the 404 an unknown id gets, so the read never says a
 * text exists. The answer names its kind, and never carries a token. There is
 * no MCP tool.
 *
 * @module services/core/approvals/doors/approval-full-detail-capability
 */
import { z } from 'zod';
import {
  ApprovalFullDetailResponseSchema,
  type ApprovalFullDetailResponse,
} from '@dorkos/shared/approval-schemas';

import {
  logUnexpectedFailure,
  UNEXPECTED_FAILURE,
} from '../../../../lib/http/unexpected-failure.js';
import { defineCapability, ownRefusals } from '../../capabilities/capability-definition.js';
import { readFullDetail } from '../approval-storable.js';

const refusals = ownRefusals({
  APPROVAL_FULL_LIST_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No waiting card has a full list.',
    when: 'no pending card with a request text this caller may read has that id',
  },
  ...UNEXPECTED_FAILURE,
});

/** `approvals.get_full_detail`: the whole request a waiting card is about. */
export const approvalFullDetailCapability = defineCapability({
  id: 'approvals.get_full_detail',
  title: 'Read the request text behind a pending card',
  description:
    'The request text behind a pending card. ' +
    'Marketplace cards answer any caller. Other cards answer the person.',
  tier: 'observe',
  area: null,
  areaNote: "Marketplace card text is open like the card; other cards' text is for the person.",
  input: z.object({ id: z.string().describe('The approval’s id.') }),
  output: ApprovalFullDetailResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/approvals/{id}/full-detail' } },
  httpErrors: refusals.httpErrors,
  invoke: async (deps, { id }, context) => {
    let answer: ApprovalFullDetailResponse | undefined;
    try {
      const db = deps.approvalWithdrawDeps?.db;
      // Unreachable once composed: `assertDeps` refuses a registry without it.
      if (!db) throw new Error('The approvals capability requires approvalWithdrawDeps.');
      answer = readFullDetail(db, id, context.request?.notAnAgentCaller === true);
    } catch (err) {
      logUnexpectedFailure('approvals.get_full_detail', err);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
    if (answer === undefined) throw refusals.refuse('APPROVAL_FULL_LIST_NOT_FOUND');
    return answer;
  },
});
