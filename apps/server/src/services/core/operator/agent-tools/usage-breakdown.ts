/**
 * Who used an account's window (DOR-3590): each chat's tokens rolled up to
 * the chat that started it, then split by agent, with an estimated share of
 * the window for each. Pure: the tool reads the facts and this adds them up.
 *
 * - **Spin-offs count toward their starter.** A chat another chat started (a
 *   spin-off, or a carry-over to this account) counts toward the top of its
 *   chain, and so toward that chat's agent, whatever folder it ran in. A
 *   spin-off in a folder no agent owns is still its starter agent's work.
 * - **The share is an estimate.** Claude does not say how a window is spent,
 *   so each row's share is the window's used percent times the row's part of
 *   the account's tokens, weighted as the API prices them
 *   ({@link TOKEN_WEIGHTS}). Shares are rounded down, so they never add up to
 *   more than the window's used percent. With no reading of the window, every
 *   share is `null`, never 0.
 * - **A chat the reader may not read** is listed without its id, title or
 *   link, so its tokens still add up in its agent's row.
 *
 * @module services/core/operator/agent-tools/usage-breakdown
 */
import type { ChatTokens } from '../../../runtimes/claude-code/accounts/transcript-tokens.js';

export type { ChatTokens };

/**
 * How much one token of each kind weighs against another, as the API prices
 * them relative to a fresh input token: output 5×, a cache write 1.25×, a
 * cache read 0.1×.
 */
export const TOKEN_WEIGHTS: Readonly<Record<keyof ChatTokens, number>> = {
  input: 1,
  output: 5,
  cacheWrite: 1.25,
  cacheRead: 0.1,
};

/** How many levels of starters a chain is followed up. */
export const MAX_CHAIN_DEPTH = 16;

/** A chat's tokens with their total. */
export interface TokenCounts extends ChatTokens {
  /** Every kind added together. */
  total: number;
}

/** One agent's part of the window. */
export interface AgentUsageRow {
  /** The agent's id, or `null` for chats no registered agent owns. */
  agentId: string | null;
  /** The agent's name, or `null` with no agent. */
  name: string | null;
  tokens: TokenCounts;
  /** Estimated percent of the window, or `null` with no reading of it. */
  sharePct: number | null;
  /** How many chats spent tokens, spin-offs included. */
  chats: number;
}

/** One chat's part of the window, its spin-offs included. */
export interface ChatUsageRow {
  /** The chat's id, or `null` for a chat the reader may not read. */
  chatId: string | null;
  /** Whether the reader may not read this chat (no id, title or link). */
  private: boolean;
  /** The agent it counts toward, or `null`. */
  agentId: string | null;
  tokens: TokenCounts;
  /** Estimated percent of the window, or `null` with no reading of it. */
  sharePct: number | null;
  /** How many chats it started that spent tokens here. */
  spinOffs: number;
}

/** The chats left off the list: their count, tokens and share. */
export interface MoreChatsRow {
  chats: number;
  tokens: TokenCounts;
  sharePct: number | null;
}

/** The whole split. */
export interface UsageBreakdown {
  total: { tokens: TokenCounts; chats: number };
  agents: AgentUsageRow[];
  chats: ChatUsageRow[];
  /** The chats past the list's length, or `null` when every one is listed. */
  moreChats: MoreChatsRow | null;
}

/** What {@link breakDownUsage} adds up. */
export interface BreakdownFacts {
  /** Each chat's tokens on the account in the window. */
  tokens: ReadonlyMap<string, ChatTokens>;
  /** The chat that started each chat, when one did. */
  starterOf: ReadonlyMap<string, string>;
  /** The agent folder each chat belongs to, when it has one. */
  agentPathOf: ReadonlyMap<string, string>;
  /** The registered agents, by folder. */
  roster: readonly { id: string; name: string; projectPath: string }[];
  /** The chats (tops of chains) the reader may read. */
  readable: ReadonlySet<string>;
  /** The window's used percent, or `null` with no reading. */
  usedPct: number | null;
  /** How many chats to list; the rest are added up in `moreChats`. */
  limit: number;
}

/** No tokens. */
function zero(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

/** Add `more` into `into`. */
function add(into: TokenCounts, more: ChatTokens): void {
  into.input += more.input;
  into.output += more.output;
  into.cacheRead += more.cacheRead;
  into.cacheWrite += more.cacheWrite;
  into.total += more.input + more.output + more.cacheRead + more.cacheWrite;
}

/** Tokens weighted as the API prices them. */
export function weightOf(tokens: ChatTokens): number {
  return (
    tokens.input * TOKEN_WEIGHTS.input +
    tokens.output * TOKEN_WEIGHTS.output +
    tokens.cacheWrite * TOKEN_WEIGHTS.cacheWrite +
    tokens.cacheRead * TOKEN_WEIGHTS.cacheRead
  );
}

/**
 * The top of a chat's chain of starters, followed at most
 * {@link MAX_CHAIN_DEPTH} levels and never round a loop.
 *
 * @param chatId - The chat.
 * @param starterOf - Each chat's starter.
 */
export function topOfChain(chatId: string, starterOf: ReadonlyMap<string, string>): string {
  const seen = new Set([chatId]);
  let top = chatId;
  for (let depth = 0; depth < MAX_CHAIN_DEPTH; depth++) {
    const starter = starterOf.get(top);
    if (starter === undefined || seen.has(starter)) break;
    seen.add(starter);
    top = starter;
  }
  return top;
}

/** A share of `usedPct`, rounded down to a tenth so the rows never add up to more. */
function shareOf(weight: number, whole: number, usedPct: number | null): number | null {
  if (usedPct === null) return null;
  if (whole <= 0) return 0;
  return Math.floor(((usedPct * weight) / whole) * 10) / 10;
}

/**
 * Split an account's window by agent and by chat, spin-offs rolled up to the
 * chat that started them.
 *
 * @param facts - What the tool read.
 */
export function breakDownUsage(facts: BreakdownFacts): UsageBreakdown {
  const agentByPath = new Map(facts.roster.map((agent) => [agent.projectPath, agent]));
  const groups = new Map<string, { tokens: TokenCounts; chats: number }>();
  const total = zero();
  for (const [chatId, tokens] of facts.tokens) {
    const top = topOfChain(chatId, facts.starterOf);
    const group = groups.get(top) ?? { tokens: zero(), chats: 0 };
    add(group.tokens, tokens);
    group.chats += 1;
    groups.set(top, group);
    add(total, tokens);
  }
  const whole = weightOf(total);
  const share = (tokens: ChatTokens) => shareOf(weightOf(tokens), whole, facts.usedPct);

  const rows: { row: ChatUsageRow; chats: number }[] = [];
  const agents = new Map<
    string | null,
    { name: string | null; tokens: TokenCounts; chats: number }
  >();
  for (const [top, group] of groups) {
    const path = facts.agentPathOf.get(top);
    const agent = path === undefined ? undefined : agentByPath.get(path);
    const agentId = agent?.id ?? null;
    const readable = facts.readable.has(top);
    rows.push({
      row: {
        chatId: readable ? top : null,
        private: !readable,
        agentId,
        tokens: group.tokens,
        sharePct: share(group.tokens),
        spinOffs: group.chats - (facts.tokens.has(top) ? 1 : 0),
      },
      chats: group.chats,
    });
    const row = agents.get(agentId) ?? { name: agent?.name ?? null, tokens: zero(), chats: 0 };
    add(row.tokens, group.tokens);
    row.chats += group.chats;
    agents.set(agentId, row);
  }

  const heaviest = <T extends { tokens: ChatTokens }>(a: T, b: T) =>
    weightOf(b.tokens) - weightOf(a.tokens);
  rows.sort((a, b) => heaviest(a.row, b.row));
  const rest = rows.slice(facts.limit);
  let moreChats: MoreChatsRow | null = null;
  if (rest.length > 0) {
    const tokens = zero();
    let chats = 0;
    for (const entry of rest) {
      add(tokens, entry.row.tokens);
      chats += entry.chats;
    }
    moreChats = { chats, tokens, sharePct: share(tokens) };
  }

  return {
    total: { tokens: total, chats: facts.tokens.size },
    agents: [...agents]
      .map(([agentId, row]) => ({
        agentId,
        name: row.name,
        tokens: row.tokens,
        sharePct: share(row.tokens),
        chats: row.chats,
      }))
      .sort(heaviest),
    chats: rows.slice(0, facts.limit).map((entry) => entry.row),
    moreChats,
  };
}
