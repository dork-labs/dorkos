/**
 * `accounts_usage_breakdown` (DOR-3590): who used a Claude account's current
 * window, by agent and by chat, with spin-offs counted toward the chat that
 * started them. A read: it changes nothing, and runs at the observe tier.
 *
 * It reads three things and adds them up in `./usage-breakdown.ts`: the
 * account's window from the usage store, each chat's tokens from the
 * account's own transcripts (Claude's, handed in), and who started each chat
 * and which agent it belongs to (the session records, handed in). What it
 * reaches in other domains comes through {@link UsageBreakdownReach}, so this
 * folder imports none of them.
 *
 * A chat the reader may not read (a person's own chat, for an agent) is
 * listed without its id, title or link. A listed title may quote outside
 * words, so the turn is marked when one does (DOR-3969), and a call in a turn
 * that already read outside words is refused below Full, as `accounts_usage`
 * is: the answer is the owner's billing state.
 *
 * @module services/core/operator/agent-tools/usage-breakdown-tool
 */
import { z } from 'zod';
import { chatRefMarkdownLink } from '@dorkos/shared/session-link';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { CapabilityToolError } from '../../capabilities/capability-definition.js';
import type { CapabilityInvocationContext } from '../../capabilities/index.js';
import type { AgentToolDeps, TaskProvenanceResolver } from '../../agent-tool-kit/agent-tool-kit.js';
import { MARKED_TURN_REFUSAL, refusedForMark } from './account-tools.js';
import {
  breakDownUsage,
  MAX_CHAIN_DEPTH,
  topOfChain,
  type ChatTokens,
  type ChatUsageRow,
} from './usage-breakdown.js';

/** What the breakdown reads in other domains, handed in at boot. */
export interface UsageBreakdownReach {
  /** Each chat's tokens on the account whose Claude folder is given, in the span. */
  transcriptTokens: (accountRoot: string, from: Date, to: Date) => Promise<Map<string, ChatTokens>>;
  /** The chat that started each of these, when another chat did (a carry-over too). */
  startersOf: (chatIds: readonly string[]) => Map<string, string>;
  /** The agent folder each of these chats belongs to, when it has one. */
  agentPathsOf: (chatIds: readonly string[]) => Map<string, string>;
  /** The chats among these the caller may read: the audit read side's one rule. */
  readableBy: (
    context: CapabilityInvocationContext | undefined,
    chatIds: readonly string[]
  ) => ReadonlySet<string>;
  /** A chat's title, or null. */
  titleOf: (chatId: string) => Promise<string | null>;
  /** Whether a chat holds outside words its title may quote. */
  holdsOutsideText: (chatId: string) => boolean;
  /** Mark the calling turn as one that read outside words, from a chat. */
  markOutside: (context: CapabilityInvocationContext) => void;
}

/** The windows a breakdown covers, with their length. */
const WINDOWS = { five_hour: 5 * 3_600_000, seven_day: 7 * 24 * 3_600_000 } as const;

/** How many chats the answer lists; the rest are added up in `moreChats`. */
export const BREAKDOWN_CHAT_LIMIT = 25;

/** `accounts_usage_breakdown`'s input. */
export const USAGE_BREAKDOWN_INPUT = z.object({
  account: z
    .string()
    .min(1)
    .describe(
      "The Claude account's id, as the account usage tool lists it, or `default` for this computer's sign-in."
    ),
  window: z
    .enum(['five_hour', 'seven_day'])
    .optional()
    .describe('The 5-hour window (`five_hour`, the default) or the weekly one (`seven_day`).'),
});

const TokensSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  total: z.number(),
});

const ShareSchema = z.number().nullable();

/** `accounts_usage_breakdown`'s answer. */
export const USAGE_BREAKDOWN_OUTPUT = z.object({
  account: z.object({ id: z.string().nullable(), label: z.string().nullable() }),
  window: z.object({
    key: z.enum(['five_hour', 'seven_day']),
    from: z.string(),
    to: z.string(),
    usedPct: ShareSchema,
    resetsAt: z.string().nullable(),
  }),
  total: z.object({ tokens: TokensSchema, chats: z.number() }),
  agents: z.array(
    z.object({
      agentId: z.string().nullable(),
      name: z.string().nullable(),
      tokens: TokensSchema,
      sharePct: ShareSchema,
      chats: z.number(),
    })
  ),
  chats: z.array(
    z.object({
      chatId: z.string().nullable(),
      title: z.string().nullable(),
      link: z.string().nullable(),
      private: z.boolean(),
      agentId: z.string().nullable(),
      tokens: TokensSchema,
      sharePct: ShareSchema,
      spinOffs: z.number(),
    })
  ),
  moreChats: z
    .object({ chats: z.number(), tokens: TokensSchema, sharePct: ShareSchema })
    .nullable(),
});

/** The answer's type. */
export type UsageBreakdownAnswer = z.infer<typeof USAGE_BREAKDOWN_OUTPUT>;

/** `accounts_usage_breakdown`'s description, which the model reads. */
export const USAGE_BREAKDOWN_DESCRIPTION =
  "Split one Claude account's current window by who used it: each agent's and each chat's " +
  'tokens, and an estimated share of the window. A chat another chat started (a spin-off) ' +
  'counts toward the chat and agent that started it, whatever folder it ran in. Chats run ' +
  'outside DorkOS on the account count too, under no agent. The share is an estimate: the ' +
  "window's used percent times each row's part of the account's tokens, weighted as the API " +
  'prices them (output 5×, cache writes 1.25×, cache reads 0.1× an input token); it is null ' +
  'when the window has no reading, never 0. Shares never add up to more than the used percent. ' +
  'Lists the 25 heaviest chats with a ready markdown link; `moreChats` adds up the rest. A ' +
  'chat you may not read is listed without its id, title or link. Reads the account’s ' +
  'transcripts, so the weekly window can take a few seconds.';

/** The window's span and reading, from the account's usage. */
function windowOf(usage: AccountUsage, key: keyof typeof WINDOWS, now: Date) {
  const length = WINDOWS[key];
  const earliest = now.getTime() - length;
  const reading = usage.windows.find((w) => w.key === key);
  const resetsAt = reading?.resetsAt ?? null;
  let from = earliest;
  let usedPct = reading?.usedPct ?? null;
  if (reading && resetsAt !== null) {
    const reset = Date.parse(resetsAt);
    // A reading past its reset says nothing of the window since: count from the reset.
    if (reading.expired) usedPct = null;
    from = reading.expired ? reset : reset - length;
  }
  from = Math.min(now.getTime(), Math.max(earliest, from));
  return { from: new Date(from), usedPct, resetsAt: reading?.expired ? null : resetsAt };
}

/** Each chat's starter, followed up its chain a level at a time. */
function startersUpChains(reach: UsageBreakdownReach, chatIds: readonly string[]) {
  const starterOf = new Map<string, string>();
  const asked = new Set<string>();
  let frontier = [...chatIds];
  for (let depth = 0; depth < MAX_CHAIN_DEPTH; depth++) {
    const ask = frontier.filter((id) => !asked.has(id));
    if (ask.length === 0) break;
    for (const id of ask) asked.add(id);
    const found = reach.startersOf(ask);
    for (const [chat, starter] of found) starterOf.set(chat, starter);
    frontier = [...found.values()];
  }
  return starterOf;
}

/** A listed chat with its title and link, when the reader may read it. */
async function describe(
  row: ChatUsageRow,
  reach: UsageBreakdownReach,
  withTitles: boolean
): Promise<UsageBreakdownAnswer['chats'][number]> {
  if (row.chatId === null) return { ...row, title: null, link: null };
  const title = withTitles ? await reach.titleOf(row.chatId) : null;
  return { ...row, title, link: chatRefMarkdownLink(row.chatId, title) };
}

/**
 * Run `accounts_usage_breakdown` for one call.
 *
 * @param tools - The tool deps, with the usage store and this read's reach.
 * @param input - The parsed input.
 * @param context - Who the registry verified is calling.
 * @param resolveProvenance - The calling session and agent, in a session.
 * @param now - The moment the window is read at.
 * @throws {CapabilityToolError} When nothing is wired, the account is unknown,
 *   or the turn is refused for its mark.
 */
export async function runAccountsUsageBreakdown(
  tools: AgentToolDeps,
  input: z.infer<typeof USAGE_BREAKDOWN_INPUT>,
  context: CapabilityInvocationContext | undefined,
  resolveProvenance?: TaskProvenanceResolver,
  now = new Date()
): Promise<UsageBreakdownAnswer> {
  const core = tools.coreReach;
  const reach = core?.usageBreakdown;
  if (!core || !reach) {
    throw new CapabilityToolError({
      error: 'The account tools have nothing wired to reach.',
      code: 'ACCOUNTS_UNWIRED',
    });
  }
  const marked = refusedForMark(core, resolveProvenance, {
    actionId: 'accounts_usage_breakdown',
    title: 'Read who used an account',
  });
  if (marked) throw new CapabilityToolError(MARKED_TURN_REFUSAL);
  const store = core.accountUsageStore();
  if (!store) throw new CapabilityToolError({ error: 'Account usage is not available yet.' });
  const [usage] = store.peek('claude-code', [input.account]);
  if (!usage) {
    throw new CapabilityToolError({
      error: 'No Claude account has that id. The account usage tool lists them.',
      code: 'ACCOUNT_NOT_FOUND',
    });
  }

  const windowKey = input.window ?? 'five_hour';
  const span = windowOf(usage, windowKey, now);
  const tokens = await reach.transcriptTokens(usage.path, span.from, now);
  const starterOf = startersUpChains(reach, [...tokens.keys()]);
  const tops = [...new Set([...tokens.keys()].map((id) => topOfChain(id, starterOf)))];
  const breakdown = breakDownUsage({
    tokens,
    starterOf,
    agentPathOf: reach.agentPathsOf(tops),
    roster: tools.meshCore?.listWithPaths() ?? [],
    readable: reach.readableBy(context, tops),
    usedPct: span.usedPct,
    limit: BREAKDOWN_CHAT_LIMIT,
  });

  const withTitles = context?.narrowedReads !== true;
  const chats = await Promise.all(breakdown.chats.map((row) => describe(row, reach, withTitles)));
  if (withTitles && context) {
    const listed = chats.flatMap((chat) => (chat.chatId === null ? [] : [chat.chatId]));
    if (listed.some((id) => reach.holdsOutsideText(id))) reach.markOutside(context);
  }
  return {
    account: { id: usage.accountId, label: usage.label },
    window: {
      key: windowKey,
      from: span.from.toISOString(),
      to: now.toISOString(),
      usedPct: span.usedPct,
      resetsAt: span.resetsAt,
    },
    total: breakdown.total,
    agents: breakdown.agents,
    chats,
    moreChats: breakdown.moreChats,
  };
}
