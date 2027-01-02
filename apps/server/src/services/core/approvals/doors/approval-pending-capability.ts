/**
 * The approvals still waiting on a person, as the capability the mount serves on
 * `GET /api/approvals/pending` (spec `agent-trust` §3.3, DOR-4978). Answering one is
 * `approvals.answer_approval` (`approval-answer-capabilities.ts`).
 *
 * **Open to every caller the login gate lets in, deliberately**: a pending card is meant to be
 * agent-readable, and it carries no token material and no agent path. Every reader sees the same
 * cards, so the page's cursor is plain. Two things differ by who is asking, each worked out from
 * the real request (`http.callerFacts`): whether answering here needs "Confirm it's you" and where
 * the answer would come from, and the names in a card's reason, which only a caller that is not an
 * agent may read (`context.request.notAnAgentCaller`), the rule the live event follows.
 *
 * With no request to ask about (below the mount) it fails rather than guess at those answers. A
 * card can quote a chat, so a failure's own words never reach the log.
 *
 * @module services/core/approvals/doors/approval-pending-capability
 */
import { PageQuerySchema } from '@dorkos/shared/paging';
import { PendingApprovalsPageSchema } from '@dorkos/shared/approval-schemas';

import {
  assertPageCursor,
  keysetPage,
  oldestFirstKey,
} from '../../../../lib/paging/keyset-page.js';
import {
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { QUIET_FAILURE_ERRORS, quietly } from '../../../../lib/http/quiet-failure.js';
import type { ApprovalService } from '../approval-service.js';
import { withReaderAskLess } from './reader-ask-less.js';
import {
  CONFIG_PATCH_CAPABILITY,
  configPatchCardTouchesFrontDoor,
} from '../model/front-door-cards.js';

/** What the read reads. */
type PendingApprovalSource = Pick<ApprovalService, 'pendingFolders' | 'listPending'>;

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The approvals waiting on a person, on `/api/approvals/pending` (DOR-4978). */
    pendingApprovalDeps?: {
      readonly approvals: PendingApprovalSource;
      /** Work out these folders' projects, so a card can name its own. */
      readonly resolveProjects: (folders: readonly string[]) => Promise<unknown>;
    };
  }
}

/** The list's name, bound into its cursors. */
const LIST = 'approvals-pending';

/** `approvals.list_pending`: every approval nobody has decided yet, oldest first. */
const listPendingApprovals = defineCapability({
  id: 'approvals.list_pending',
  title: 'List approvals waiting on a person',
  description:
    'Approvals an agent has requested and nobody has decided yet, oldest first. Expired requests ' +
    'are excluded, and no answer here ever carries token material. A page at a time: pass ' +
    '`nextCursor` back as `cursor` for the next page; null on the last one.',
  tier: 'observe',
  area: null,
  areaNote: 'reading which requests wait on a person; it answers none of them',
  input: PageQuerySchema.strict(),
  output: PendingApprovalsPageSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/approvals/pending',
      callerFacts: ['answeringFrom', 'atThisComputer', 'goesOnWithoutSheet'],
    },
  },
  httpErrors: QUIET_FAILURE_ERRORS,
  invoke: async (deps, query, context) =>
    quietly('approvals.list_pending', async () => {
      const { approvals, resolveProjects } = deps.pendingApprovalDeps ?? {};
      const request = context.request;
      const caller = request?.callerFacts;
      if (!approvals || !resolveProjects || !request || !caller?.answeringFrom) {
        throw new Error('The pending approvals are read over HTTP, once approvals are kept.');
      }
      const from = await caller.answeringFrom();
      const here = caller.atThisComputer === true;
      // A cursor this list did not give is refused before the list is read.
      assertPageCursor(LIST, query.cursor, invalidCursor);
      // Resolve the asking folders' projects first (spec `flow-multiproject` §6.2), so every card
      // this read builds carries its project.
      await resolveProjects(approvals.pendingFolders());
      // Names in a card's reason, and what it may offer, only for a reader the live event sends
      // names to.
      const rows = approvals.listPending(request.notAnAgentCaller === true);
      const page = keysetPage(
        LIST,
        rows,
        (card) => oldestFirstKey([card.requestedAt, card.approvalId]),
        query,
        invalidCursor
      );
      return {
        approvals: page.items.map((card) => {
          // A front-door settings card is confirmed at this computer too, so its card says so
          // there rather than springing the sheet (Security M1 on #3878).
          const deskConfirms =
            here &&
            card.capabilityId === CONFIG_PATCH_CAPABILITY &&
            configPatchCardTouchesFrontDoor(card.approvalId) &&
            caller.goesOnWithoutSheet !== true;
          const hint = from ?? (deskConfirms ? 'this computer' : undefined);
          return {
            // A save goes on with no sheet only while no owner exists, and then the front-door
            // bar lets nobody but the person at this computer through.
            ...withReaderAskLess(card, request, caller.goesOnWithoutSheet !== true),
            answerNeedsStepUp: !here || deskConfirms,
            ...(hint ? { answeringFrom: hint } : {}),
          };
        }),
        nextCursor: page.nextCursor,
      };
    }),
});

/** The approvals waiting on a person, served on `/api/approvals/pending` by the mount. */
export const pendingApprovalsDomain: CapabilityDomain = {
  name: 'approvals',
  assertDeps: (deps) => {
    if (!deps.pendingApprovalDeps) throw new Error('The pending approvals are unavailable.');
  },
  capabilities: [listPendingApprovals],
};
