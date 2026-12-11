/**
 * The three mini app lists that keep a person's own details from an agent,
 * served by the capability mount on `/api/extensions` (DOR-4978, A1 ruling R5):
 *
 * | Capability                          | Path                                    |
 * | ----------------------------------- | --------------------------------------- |
 * | `extensions.list_pending_approvals` | `GET /api/extensions/pending-approvals` |
 * | `extensions.list_stale_approvals`   | `GET /api/extensions/stale-approvals`   |
 * | `extensions.list_step_up_risks`     | `GET /api/extensions/step-up-risks`     |
 *
 * ## Who reads what: the hand routes' readers
 *
 * None of them refuses anyone. The two approval lists show the person, or a
 * program holding the person's key, every field; an agent gets each row without
 * its folder (and, waiting, without the request code), and cursors bound to its
 * own kind of reader. They ask the mount one yes/no answer,
 * `context.request.notAnAgentCaller` (ADR 261125-114705, amendment 14), worked
 * out from `readCallerPrincipal` as the hand routes asked it. Off HTTP it is
 * absent and counts as no, so an in-process call reads the agent's view. The
 * step-up list names mini apps and agents the Settings page shows, and asked
 * nobody who was calling.
 *
 * No MCP tool: an agent reads them through `dorkos call`, as it could fetch
 * the hand routes. Every failure answers its hand route's sentence.
 *
 * @module services/extensions/http-capabilities/extension-approval-list-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema } from '@dorkos/shared/paging';
import { StepUpExtensionRiskSchema } from '@dorkos/shared/step-up';
import {
  PendingExtensionApprovalsPageSchema,
  StaleExtensionApprovalsPageSchema,
} from '@dorkos/shared/extension-list-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { assertPageCursor, keysetPage } from '../../../lib/paging/keyset-page.js';
import { logger } from '../../../lib/logger.js';
import { listPendingExtensionApprovals } from '../extension-approval-queue.js';
import { listStaleApprovals } from '../removal/extension-removal.js';
import { currentStepUpExtensionRisks } from '../step-up/step-up-extension-risk.js';
import {
  pendingApprovalKey,
  readerList,
  staleApprovalKey,
} from '../listing/extension-list-pages.js';
import { readyExtensionPersonDeps } from './extension-person-capabilities.js';

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading which mini apps wait for a person, and which keep step-up off';

/** How every paged list reads, said in each description. */
const PAGES =
  ' A page at a time: pass `nextCursor` back as `cursor` for the next; a cursor this list did ' +
  'not give, or gave another kind of reader, is refused with `400 invalid_request`.';

/**
 * Whether the reader sees a person's own details: the person, or a program
 * with their key, never an agent. Absent off HTTP, so it counts as no there.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function forPerson(context: CapabilityHandlerContext): boolean {
  return context.request?.notAnAgentCaller === true;
}

/**
 * Run a list's read, or refuse with its hand route's sentence.
 *
 * @param code - The tool code the failure answers with.
 * @param what - What was being read, for the log.
 * @param read - Reads and shapes the page.
 */
async function readOrRefuse<T>(code: string, what: string, read: () => T | Promise<T>) {
  try {
    return await read();
  } catch (error) {
    // A cursor this list did not give is the caller's mistake, not a failed read.
    if (error instanceof CapabilityToolError) throw error;
    logger.error(`[Extensions] Failed to list ${what}`, error);
    throw new CapabilityToolError({ code, error: code });
  }
}

/** `extensions.list_pending_approvals`: every mini app waiting for a first yes. */
export const listPendingApprovalsCapability = defineCapability({
  id: 'extensions.list_pending_approvals',
  title: 'List the mini apps waiting to be turned on',
  description:
    'Every installed mini app waiting for a person to let it run, newest waiting first. One ' +
    'is listed when a person or the marketplace installed it, it is not turned off, it may not ' +
    'run yet, and it was not declined with "Not now" at its current path, plugin and version. ' +
    '`sourceLabel` and `why` are display text, never used to decide trust. An agent gets each ' +
    'row without `path`, without any folder in `sourceLabel` and without `requestCode`. One ' +
    `answered while paging, or one whose wait restarts when DorkOS does, can repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: PendingExtensionApprovalsPageSchema,
  surfaces: { http: { method: 'get', path: '/api/extensions/pending-approvals' } },
  invoke: async (deps, query, context) => {
    const { manager, approvalRequestCode } = await readyExtensionPersonDeps(deps);
    const person = forPerson(context);
    const list = readerList('pending-approvals', person);
    return readOrRefuse('EXTENSION_PENDING_FAILED', 'extensions waiting for approval', async () => {
      // A cursor this reader was not given is refused before the list is read.
      assertPageCursor(list, query.cursor, invalidCursor);
      const rows = await listPendingExtensionApprovals(manager, { forPerson: person });
      const page = keysetPage(list, rows, pendingApprovalKey, query, invalidCursor);
      const code = person ? approvalRequestCode : undefined;
      return {
        approvals: page.items.map((approval) => ({
          ...approval,
          ...(code ? { requestCode: code(approval.id) } : {}),
        })),
        nextCursor: page.nextCursor,
      };
    });
  },
});

/** `extensions.list_stale_approvals`: approvals whose mini app is gone. */
export const listStaleApprovalsCapability = defineCapability({
  id: 'extensions.list_stale_approvals',
  title: 'List approvals whose mini app is gone',
  description:
    'Every mini app id that still has a run approval, approved source or permission set ' +
    'recorded although no copy of it is installed anywhere. Settings shows each as "Folder ' +
    'missing" with Forget. An agent gets each row without its `path`. By id, Z to A; one ' +
    `forgotten or reinstalled while paging can repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: StaleExtensionApprovalsPageSchema,
  surfaces: { http: { method: 'get', path: '/api/extensions/stale-approvals' } },
  invoke: async (deps, query, context) => {
    const { manager } = await readyExtensionPersonDeps(deps);
    const person = forPerson(context);
    const list = readerList('stale-approvals', person);
    return readOrRefuse('EXTENSION_STALE_FAILED', 'approvals left behind', () => {
      assertPageCursor(list, query.cursor, invalidCursor);
      const page = keysetPage(
        list,
        listStaleApprovals(manager),
        staleApprovalKey,
        query,
        invalidCursor
      );
      return {
        approvals: page.items.map((row) =>
          person ? row : { id: row.id, path: null, plugin: row.plugin }
        ),
        nextCursor: page.nextCursor,
      };
    });
  },
});

/** `extensions.list_step_up_risks`: the loaded mini apps that keep "Confirm it's you" off. */
export const listStepUpRisksCapability = defineCapability({
  id: 'extensions.list_step_up_risks',
  title: 'List the mini apps that keep confirming off',
  description:
    'Each loaded mini app that keeps "Confirm it’s you" off, and why: it sits in an agent’s ' +
    'folder (`agent-folder`, with that agent’s name), or its files changed since a person ' +
    'approved them (`changed`). Bounded by the mini apps this computer has loaded, so it is ' +
    'one answer, not pages.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  // The hand route read no query, so a stray parameter is dropped, never refused.
  input: z.object({}),
  output: z.object({ risks: z.array(StepUpExtensionRiskSchema) }),
  surfaces: { http: { method: 'get', path: '/api/extensions/step-up-risks' } },
  invoke: async (deps) => {
    // The risks are read from the records, so they wait for the first scan too.
    await readyExtensionPersonDeps(deps);
    return { risks: currentStepUpExtensionRisks() };
  },
});

/** The three lists, added to the extensions domain (`extension-list-capabilities.ts`). */
export const extensionApprovalListCapabilities = [
  listPendingApprovalsCapability,
  listStaleApprovalsCapability,
  listStepUpRisksCapability,
] as const;
