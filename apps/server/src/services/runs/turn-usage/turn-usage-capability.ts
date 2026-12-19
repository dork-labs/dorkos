/**
 * `runs.turn_usage` (DOR-5015), on `GET /api/runs/turn-usage`: what agent
 * turns on this computer used, grouped by agent, chat, model, runtime or day,
 * over a window. Read from the turn usage ledger; names are joined at read
 * time, and an agent that was removed shows as removed, never by an old name.
 *
 * Security's rule, the same as for clearing it: any caller whose level allows
 * it may read, our own agents included; a caller on the network is refused,
 * and so is a turn that read words from outside the team. An agent sees only
 * the chats it may read. No agent tool.
 *
 * @module services/runs/turn-usage/turn-usage-capability
 */
import { z } from 'zod';
import {
  TurnUsageGroupingSchema,
  TurnUsageModelSchema,
  TurnUsageReportSchema,
  type TurnUsageReport,
} from '@dorkos/shared/turn-port';
import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { getRunRecord } from '../index.js';

/** The window a read covers when it names none: the last 30 days. */
const TURN_USAGE_DEFAULT_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The most groups one page holds. */
const TURN_USAGE_PAGE_LIMIT = 500;

/** The widest clock offset from UTC a reader may name: 14 hours. */
const TURN_USAGE_MAX_OFFSET_MINUTES = 14 * 60;

/** `runs.turn_usage`'s input, raw so a bad grouping reaches the handler and gets its own 400. */
const TurnUsageInputSchema = z.object({
  groupBy: z
    .string()
    .optional()
    .describe('How to group turns: `agent` (the default), `chat`, `model`, `runtime` or `day`.'),
  from: z
    .string()
    .optional()
    .describe('Turns kept at or after this time, ISO 8601. Defaults to 30 days before `to`.'),
  to: z.string().optional().describe('Turns kept before this time, ISO 8601. Defaults to now.'),
  agentId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Count only this agent’s turns, by its id.'),
  model: TurnUsageModelSchema.optional().describe('Count only turns of this model id.'),
  utcOffsetMinutes: z.coerce
    .number()
    .int()
    .min(-TURN_USAGE_MAX_OFFSET_MINUTES)
    .max(TURN_USAGE_MAX_OFFSET_MINUTES)
    .optional()
    .describe(
      'For `day`: the reader’s clock as minutes from UTC (`-360` for UTC-6), so days start at ' +
        'their midnight. UTC when left out.'
    ),
  cursor: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe(
      'The `nextCursor` of the page before; leave it out for the first page. Send the same ' +
        '`groupBy`, `from` and `to` with it: the default window moves with the clock.'
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(TURN_USAGE_PAGE_LIMIT)
    .default(100)
    .describe(`How many groups this page holds, 1 to ${TURN_USAGE_PAGE_LIMIT}.`),
});

/** Whether a turn read words from outside the team, by its chat and its agent's home. */
export type OutsideWordsCheck = (sessionId: string | undefined, agentPath: string) => boolean;

/**
 * Set at start-up from the turn marks (`core-stores.ts`); until then every
 * agent caller reads as one that read outside words, and is refused.
 */
let readOutsideWords: OutsideWordsCheck = () => true;

/**
 * Hand in the turn marks' outside-words check (start-up).
 *
 * @param check - The check, or `undefined` to refuse every agent caller again.
 */
export function setTurnUsageOutsideWordsCheck(check: OutsideWordsCheck | undefined): void {
  readOutsideWords = check ?? (() => true);
}

/** An ISO time from the input, or a refusal. */
function timeOf(value: string): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) {
    throw new CapabilityToolError({
      code: 'INVALID_TURN_USAGE_RANGE',
      error: 'Give the window as two ISO times, from before to.',
    });
  }
  return new Date(at).toISOString();
}

/**
 * Refuse a caller Security keeps out: one on the network, and a turn that
 * read words from outside the team. A call with no request facts is refused
 * too: every door that serves this read states them.
 */
function refuseOutsiders(context: CapabilityHandlerContext | undefined): void {
  if (!context?.request || context.request.fromNetwork) {
    throw new CapabilityToolError({
      code: 'TURN_USAGE_NETWORK_REFUSED',
      error: 'Usage history can be read only on this computer.',
    });
  }
  // A machine that presented an agent token nobody could resolve: who it is, and what its
  // turn read, are unknown, so it is refused rather than read as a person.
  if (context.agentIdentityPresented === true && !context.identity) {
    throw new CapabilityToolError({
      code: 'TURN_USAGE_MARKED_TURN',
      error: 'A turn that read words from outside the team can’t read usage history.',
    });
  }
  if (context.identity && readOutsideWords(context.sessionId, context.identity.agentPath)) {
    throw new CapabilityToolError({
      code: 'TURN_USAGE_MARKED_TURN',
      error: 'A turn that read words from outside the team can’t read usage history.',
    });
  }
}

/**
 * Which of these chats the caller may read, or `undefined` when it may read
 * them all (a person). The audit trail's visibility rules, handed in by the
 * run capabilities (`run-capabilities.ts`).
 */
export type ReadableChats = (
  context: CapabilityHandlerContext | undefined,
  chats: readonly string[]
) => ReadonlySet<string> | undefined;

/**
 * The ledger's turns in a window, grouped. An agent caller sees only the chats it may read.
 *
 * @param input - The grouping and the window.
 * @param context - Who calls.
 * @param readableChats - Which chats the caller may read.
 * @param now - The clock, for the default window.
 * @internal Exported for testing.
 */
export function turnUsageReport(
  input: z.input<typeof TurnUsageInputSchema>,
  context: CapabilityHandlerContext | undefined,
  readableChats: ReadableChats,
  now: () => number = () => Date.now()
): TurnUsageReport {
  refuseOutsiders(context);
  const grouping = TurnUsageGroupingSchema.safeParse(input.groupBy ?? 'agent');
  if (!grouping.success) {
    throw new CapabilityToolError({
      code: 'INVALID_TURN_USAGE_GROUPING',
      error: 'Group usage by agent, chat, model, runtime or day.',
    });
  }
  const to = input.to !== undefined ? timeOf(input.to) : new Date(now()).toISOString();
  const from =
    input.from !== undefined
      ? timeOf(input.from)
      : new Date(Date.parse(to) - TURN_USAGE_DEFAULT_DAYS * DAY_MS).toISOString();
  if (Date.parse(from) >= Date.parse(to)) {
    throw new CapabilityToolError({
      code: 'INVALID_TURN_USAGE_RANGE',
      error: 'Give the window as two ISO times, from before to.',
    });
  }
  const ledger = getRunRecord()?.usage;
  if (!ledger) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  const onlyChats = readableChats(context, ledger.chatsIn(from, to));
  const groupBy = grouping.data;
  // The order is the ledger's (cost, then key), so a page's place is its offset.
  // One group past the page says whether another follows.
  // Held to a whole number SQLite can bind: a cursor of any length is only digits.
  const start =
    input.cursor === undefined ? 0 : Math.min(Number(input.cursor), Number.MAX_SAFE_INTEGER);
  const limit = Number(input.limit ?? 100);
  const page = ledger.summarize({
    groupBy,
    from,
    to,
    ...(onlyChats ? { onlyChats } : {}),
    ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.utcOffsetMinutes !== undefined
      ? { utcOffsetMinutes: Number(input.utcOffsetMinutes) }
      : {}),
    offset: start,
    limit: limit + 1,
  });
  const groups = page.slice(0, limit);
  return {
    groupBy,
    from,
    to,
    groups,
    nextCursor: page.length > limit ? String(start + limit) : null,
    // The oldest kept turn is the whole ledger's, so a caller held to some chats
    // (an agent) is not told it.
    since: onlyChats ? null : ledger.firstAt(),
  };
}

/**
 * `runs.turn_usage`: the turn usage ledger, grouped, over a window.
 *
 * @param readableChats - Which chats a caller may read.
 */
export const turnUsageCapability = (readableChats: ReadableChats) =>
  defineCapability({
    id: 'runs.turn_usage',
    title: 'Read the usage history',
    description:
      'What agent turns on this computer used (turns, tokens in and out, prompt-cache reads and ' +
      'writes, cost, time, tool calls, turns with no cost), grouped by `agent`, `chat`, `model`, ' +
      '`runtime` or `day` over a window (the last 30 days unless `from` and `to` say ' +
      'otherwise), optionally for one `agentId` or `model`. Biggest cost first; `since` is when ' +
      'the oldest kept turn was kept. An agent that was removed shows as removed. Callers on the ' +
      'network are refused.',
    tier: 'observe',
    area: null,
    areaNote: 'reading',
    input: TurnUsageInputSchema,
    output: TurnUsageReportSchema,
    surfaces: { http: { method: 'get', path: '/api/runs/turn-usage' } },
    invoke: async (_deps, input, context) => turnUsageReport(input, context, readableChats),
  });
