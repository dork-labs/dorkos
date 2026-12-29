/**
 * The hook requests a person said no to, as the capability the mount serves on
 * `GET /api/approvals/declined-hooks` (DOR-4978): a page at a time, newest decision first, cut in
 * SQL (DOR-4982).
 *
 * Only a person reads it (`http.decisionSubject: 'declined hooks'`), and every person sees the same
 * rows, so the cursor is plain. No approval token or saved request object is ever returned. There
 * is no MCP tool.
 *
 * @module services/core/approvals/doors/declined-hooks-capability
 */
import { DeclinedHookApprovalsPageSchema } from '@dorkos/shared/approval-schemas';
import { PageQuerySchema } from '@dorkos/shared/paging';

import { encodePageCursor, openPageCursor } from '../../../../lib/paging/keyset-page.js';
import { defineCapability, invalidCursor } from '../../capabilities/capability-definition.js';

/** The list name the cursors are bound to. */
const LIST = 'declined-hooks';

/** `approvals.list_declined_hooks`: the hook requests a person said no to. */
export const declinedHooksCapability = defineCapability({
  id: 'approvals.list_declined_hooks',
  title: 'List declined hook requests',
  description:
    'Person-only history, newest decision first: the latest decline of each package in each ' +
    'folder. No tokens or saved full request objects are returned. A page at a time: pass ' +
    '`nextCursor` back as `cursor` for the next page; null on the last one.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s own past answers; agents are refused',
  input: PageQuerySchema.strict(),
  output: DeclinedHookApprovalsPageSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/approvals/declined-hooks',
      audience: 'person',
      callerBar: 'decision-authority',
      decisionSubject: 'declined hooks',
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: a page size or cursor this list doesn’t take.' },
    403: { description: '`person_only`: a person must read this history.' },
  },
  invoke: async (deps, { cursor, limit }) => {
    const read = deps.approvalWithdrawDeps?.declinedHooks;
    if (!read) throw new Error('The declined hook list has no approval service to read.');
    const after = cursor === undefined ? undefined : openPageCursor(LIST, cursor, invalidCursor);
    const page = read({ ...(after ? { after } : {}), limit });
    return {
      approvals: page.approvals,
      nextCursor: page.next ? encodePageCursor(LIST, page.next) : null,
    };
  },
});
