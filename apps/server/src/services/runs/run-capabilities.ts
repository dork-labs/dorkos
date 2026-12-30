/**
 * `runs.chat_runs` (spec `turns-survive-restarts` §4.6, DOR-5212): a chat's
 * runs for integrations, served by the capability mount on
 * `GET /api/sessions/{sessionId}/runs` (ADR 261123-170830). The same list the
 * session snapshot and every `run_update` carry, so a script reads what
 * every window shows: the live run, the waiting runs and, while nothing is
 * live, the run that ended last with its line.
 *
 * It names statuses and lines, never a turn's words. The session read guard
 * in front of every other `/api/sessions/:id/*` route never runs for a path
 * the mount serves, so it is folded in here: an agent caller gets the same
 * 404 for a chat it may not read as for one that does not exist.
 *
 * `runs.account_waits` (DOR-3115), on `GET /api/runs/account-waits`, is the
 * person's read of which agents wait on which account, for a signed-out
 * account's row in Settings and the sign-in banner.
 *
 * `runs.clear_turn_usage` (DOR-5017), on `DELETE /api/runs/turn-usage`,
 * deletes the turn usage ledger. Security's call: any caller whose level
 * allows an `act` may, our own agents included, with an audit record of who
 * and how many rows; a caller on the network is refused (the mount refuses an
 * `act` with no `network` rule), and a turn marked by an outsider's words
 * asks a person first (`marked-turn-holds.ts`). No agent tool.
 *
 * @module services/runs/run-capabilities
 */
import { z } from 'zod';
import {
  AccountWaitsSchema,
  ChatRunsPageSchema,
  type AccountWaits,
  type ChatRunsPage,
} from '@dorkos/shared/run-schemas';
import { type CapabilityInvocationContext } from '../core/capabilities/index.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { readerFor } from '../record/audit/audit-capabilities.js';
import { auditTrail, recordAudit } from '../record/audit/audit-trail.js';
import { readableSessionIds } from '../record/audit/session-visibility.js';
import { getRunRecord } from './index.js';
import { turnUsageCapability } from './turn-usage/turn-usage-capability.js';
import { runDoorCapabilities } from './sends/run-doors.js';

/** The most runs one page holds. */
const CHAT_RUNS_PAGE_LIMIT = 200;

/** `runs.chat_runs`'s input: the chat, and where this page starts. */
const ChatRunsInputSchema = z.object({
  /** The chat, by its session id. */
  id: z.string().uuid(),
  /** The `nextCursor` of the page before; absent for the first page. */
  cursor: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe('The `nextCursor` of the page before; leave it out for the first page.'),
  /** How many runs this page holds at most. */
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CHAT_RUNS_PAGE_LIMIT)
    .default(50)
    .describe(`How many runs this page holds, 1 to ${CHAT_RUNS_PAGE_LIMIT}.`),
});

/**
 * One page of a chat's runs, oldest first, after `cursor` (a run's `chatSeq`).
 *
 * @param input - The chat, the cursor and the page size.
 * @param context - Who calls: an agent reads only a chat it may read.
 * @internal Exported for testing.
 */
export function chatRunsPage(
  input: z.infer<typeof ChatRunsInputSchema>,
  context?: CapabilityInvocationContext
): ChatRunsPage {
  const reader = readerFor({ accounts: auditTrail()?.accounts }, context);
  if (!readableSessionIds(reader, [input.id]).has(input.id)) {
    throw new CapabilityToolError({ code: 'SESSION_NOT_FOUND', error: 'No chat with that id.' });
  }
  const record = getRunRecord();
  if (!record) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  // A gone boot's live run is retired first, as every reader of one does (§4.7).
  record.store.liveRunOf(input.id);
  const after = input.cursor === undefined ? 0 : Number(input.cursor);
  const rest = record.view(input.id).filter((run) => run.chatSeq > after);
  const runs = rest.slice(0, input.limit);
  const last = runs.at(-1);
  return {
    runs,
    nextCursor: rest.length > runs.length && last ? String(last.chatSeq) : null,
  };
}

/**
 * The agents waiting on each account (DOR-3115): runs that wait as
 * `account_out`, grouped by the account each would use, so a signed-out
 * account's row can say how many agents wait on it. A run with no agent, or
 * one that began waiting before the account was recorded, is left out.
 */
function accountWaits(): AccountWaits {
  const record = getRunRecord();
  if (!record) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  const byAccount = new Map<string, Set<string>>();
  for (const run of record.store.accountWaits()) {
    const accountId = run.endingDetail.waitsOn;
    if (accountId === undefined || run.agentId === null) continue;
    const agents = byAccount.get(accountId) ?? new Set<string>();
    agents.add(run.agentId);
    byAccount.set(accountId, agents);
  }
  return {
    accounts: [...byAccount].map(([accountId, agents]) => ({ accountId, agentIds: [...agents] })),
  };
}

/**
 * Delete every row of the turn usage ledger (DOR-5017), and write who did it
 * and how many rows went to the audit log.
 *
 * @internal Exported for testing.
 */
export function clearTurnUsage(): { removed: number } {
  const ledger = getRunRecord()?.usage;
  if (!ledger) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  const removed = ledger.clear();
  recordAudit({
    action: 'turn_usage.cleared',
    operation: 'remove',
    target: { type: 'turn_usage', id: 'turn_usage', name: 'Usage history' },
    outcome: 'ok',
    change: [{ field: 'rows', before: removed, after: 0 }],
    summary: `Cleared the usage history (${removed} ${removed === 1 ? 'turn' : 'turns'})`,
  });
  return { removed };
}

/** The run record's domain: what integrations read of a chat's runs. */
export const runsDomain: CapabilityDomain = {
  name: 'runs',
  capabilities: [
    defineCapability({
      id: 'runs.chat_runs',
      title: 'List a chat’s runs',
      description:
        'A chat’s runs, from its run record: the live run, the runs waiting behind it with ' +
        'their place and why they wait, and, while nothing is live, the run that ended last, ' +
        'with how it ended and the line a person sees (`restart_stopped`: DorkOS restarted ' +
        'during that reply and nothing continues it). An earlier Stop may still await confirmation. ' +
        'A newest message that waited too long to start is listed as `cancelled`, with the line ' +
        '`waited_too_long`. Oldest first; page with `limit` and ' +
        'the returned `nextCursor`. Statuses only, never what was said.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: ChatRunsInputSchema,
      output: ChatRunsPageSchema,
      surfaces: {
        http: {
          method: 'get',
          path: '/api/sessions/{sessionId}/runs',
          params: { sessionId: 'id' },
        },
      },
      invoke: async (_deps, input, context) => chatRunsPage(input, context),
    }),
    defineCapability({
      id: 'runs.account_waits',
      title: 'List the agents waiting on each account',
      description:
        'The agents whose runs wait because no account had room (`account_out`), grouped by ' +
        'the account each run would use. Ids only, never what was said.',
      tier: 'observe',
      area: null,
      areaNote: 'a person’s own runtime settings screen and sign-in banner',
      input: z.object({}),
      output: AccountWaitsSchema,
      surfaces: {
        http: { method: 'get', path: '/api/runs/account-waits', audience: 'person' },
      },
      invoke: async () => accountWaits(),
    }),
    defineCapability({
      id: 'runs.clear_turn_usage',
      title: 'Clear the usage history',
      description:
        'Delete every row of the turn usage ledger: what each agent turn on this computer ' +
        'used. It cannot be undone; the audit log records who cleared it and how many turns ' +
        'went. Callers on the network are refused.',
      tier: 'act',
      area: null,
      areaNote: 'DorkOS’s own record of what turns used; it changes nothing that runs',
      input: z.object({}).strict(),
      output: z.object({ removed: z.number().int().nonnegative() }),
      surfaces: { http: { method: 'delete', path: '/api/runs/turn-usage' } },
      invoke: async () => clearTurnUsage(),
    }),
    turnUsageCapability((context, chats) => {
      const reader = readerFor({ accounts: auditTrail()?.accounts }, context);
      return reader.kind === 'agent' ? readableSessionIds(reader, chats) : undefined;
    }),
    // A run read and stopped by id, for whoever may read it (send-to-an-agent §9).
    ...runDoorCapabilities,
  ],
};
