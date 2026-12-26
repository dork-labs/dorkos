/**
 * The full list behind a waiting Marketplace summary card (DOR-3070), as the capability the mount
 * serves on `GET /api/approvals/{id}/full-detail` (DOR-4978): the same answer and refusal the hand
 * route had.
 *
 * Open like the list of waiting cards: it is the same card's text, swept for secrets the same way,
 * and it never carries a token. There is no MCP tool.
 *
 * @module services/core/approvals/doors/approval-full-detail-capability
 */
import { z } from 'zod';
import { ApprovalFullDetailResponseSchema } from '@dorkos/shared/approval-schemas';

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
    when: 'no pending card with a full list has that id',
  },
  ...UNEXPECTED_FAILURE,
});

/** `approvals.get_full_detail`: everything a waiting Marketplace card is about. */
export const approvalFullDetailCapability = defineCapability({
  id: 'approvals.get_full_detail',
  title: 'Read everything a pending Marketplace card is about',
  description:
    'The full list behind a Marketplace summary card: every reinstall or install and ' +
    'everything it would run, written out whole and swept for secrets, as the approval is bound ' +
    'to it. Only while the card is pending; 404 for any other approval.',
  tier: 'observe',
  area: null,
  areaNote: 'the text of a card any caller may already read',
  input: z.object({ id: z.string().describe('The approval’s id.') }),
  output: ApprovalFullDetailResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/approvals/{id}/full-detail' } },
  httpErrors: refusals.httpErrors,
  invoke: async (deps, { id }) => {
    let text: string | undefined;
    try {
      const db = deps.approvalWithdrawDeps?.db;
      // Unreachable once composed: `assertDeps` refuses a registry without it.
      if (!db) throw new Error('The approvals capability requires approvalWithdrawDeps.');
      text = readFullDetail(db, id);
    } catch (err) {
      logUnexpectedFailure('approvals.get_full_detail', err);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
    if (text === undefined) throw refusals.refuse('APPROVAL_FULL_LIST_NOT_FOUND');
    return { text };
  },
});
