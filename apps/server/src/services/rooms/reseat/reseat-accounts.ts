/**
 * Which accounts a turn or a room seat may move to when its own runs out
 * (Security Must 4), and the facts the turn account rule reads about them
 * (DOR-5190). A seat's automatic move asks that rule; {@link pickReseatAccount}
 * is a person's or an agent's own move.
 *
 * The candidates are core's own ranking for the folder's project
 * (`coreRanking` in `account-ranking.ts`): the accounts a person allowed in
 * Settings → Runtimes, in weekly-then-5-hour headroom order. Never the
 * account advisor, so a move never waits on an extension, and nothing from the
 * agent's own folder. From those this takes the first that is on the same
 * runtime, is not the seat's own, is not DorkOS credits (credits spend money,
 * and only a person picks them), is not kept out of automatic moves (a
 * person's `noAutoMove` on the account; only a person naming it may move a
 * seat there), and is neither out nor nearly out.
 *
 * Pure: the ranking is an input.
 *
 * @module services/rooms/reseat/reseat-accounts
 */
import {
  CREDITS_ACCOUNT_ID,
  IMPLICIT_ACCOUNT_ID,
  type AccountUsage,
} from '@dorkos/shared/account-usage';
import {
  mayPickAccount,
  stopsOneModel,
  type AccountFact,
  type AccountRoom,
} from '@dorkos/shared/turn-account';
import { mayAutoPick, type RankedAccount } from '../../core/usage/account-ranking.js';
import {
  claudeRootBillsOwnPlan,
  mayAutoPickClaudeRoot,
} from '../../runtimes/claude-code/accounts/account-login-metadata.js';

/** The share of the 5-hour or weekly window at which an account counts as nearly out. */
export const NEARLY_OUT_PCT = 95;

/** The windows {@link NEARLY_OUT_PCT} is read against. */
const WATCHED_WINDOWS = ['five_hour', 'seven_day'] as const;

/** Where a seat may move, or when the soonest account is usable again. */
export type ReseatPick =
  { kind: 'move'; account: RankedAccount } | { kind: 'none'; earliestResetAt: string | null };

/**
 * Whether an account is out of usage, or at {@link NEARLY_OUT_PCT} or more of
 * its 5-hour or weekly window. Unknown usage is not nearly out: an account
 * nobody has measured yet is still worth trying.
 *
 * @param usage - The account's usage.
 * @internal Exported for testing.
 */
export function nearlyOut(usage: AccountUsage): boolean {
  if (usage.state === 'limited') return true;
  return usage.windows.some(
    (w) =>
      (WATCHED_WINDOWS as readonly string[]).includes(w.key) &&
      w.usedPct !== null &&
      w.usedPct >= NEARLY_OUT_PCT
  );
}

/**
 * How far through its tightest watched window (5-hour or weekly) an account is, 0 to 100, or
 * `null` when no such window has a current reading. A window that has expired, or that the usage
 * store left out as stale, counts as no reading. An account that is out reads 100. Read by the agent's
 * own move (DOR-3145), where an unknown reading is a reason not to move, never to move.
 *
 * @param usage - The account's usage, or `null` when nobody has measured it.
 */
export function highestUsedPct(usage: AccountUsage | null): number | null {
  if (usage === null) return null;
  if (usage.state === 'limited') return 100;
  const read = usage.windows
    .filter(
      (w) =>
        (WATCHED_WINDOWS as readonly string[]).includes(w.key) && w.usedPct !== null && !w.expired
    )
    .map((w) => w.usedPct as number);
  return read.length === 0 ? null : Math.max(...read);
}

/**
 * The accounts a seat on this runtime may move to: the same runtime, never
 * DorkOS credits, never a Claude Code folder whose own settings bill per token
 * (an API key, a key helper, another endpoint; DOR-3248) unless a person is
 * choosing, never one the
 * project does not allow, and never one a person kept out of automatic moves
 * unless `opts.keptOut` says a person is choosing. The one filter every pick
 * and every offer goes through. The seat's own account is still in the list;
 * callers that offer a move leave it out.
 *
 * @param ranking - Core's ranking for the folder's project, best first.
 * @param runtime - The seat's runtime.
 * @param opts.keptOut - `true` to keep accounts kept out of automatic moves in
 *   the list, and folders that bill per token: only for a person's own pick,
 *   never for a move DorkOS makes.
 * @param opts.signinHealthy - Whether a Claude Code folder's sign-in may be picked.
 * @param opts.billsOwnPlan - Whether a launch on a Claude Code folder is proved to
 *   bill its own plan; read from the folder's settings by default.
 */
export function reseatCandidates(
  ranking: readonly RankedAccount[],
  runtime: string,
  opts: {
    keptOut?: boolean;
    signinHealthy?: (root: string) => boolean;
    billsOwnPlan?: (root: string) => boolean;
  } = {}
): RankedAccount[] {
  const billsOwnPlan = opts.billsOwnPlan ?? claudeRootBillsOwnPlan;
  return ranking.filter(
    (row) =>
      row.runtime === runtime &&
      row.id !== CREDITS_ACCOUNT_ID &&
      row.creditsFolder !== true &&
      (runtime !== 'claude-code' ||
        (row.usage.path !== null &&
          (opts.signinHealthy?.(row.usage.path) ?? mayAutoPickClaudeRoot(row.usage.path)) &&
          // A person may still name a folder that bills per token; nothing picks one on its own.
          (opts.keptOut === true || billsOwnPlan(row.usage.path)))) &&
      !row.notAllowed &&
      (opts.keptOut === true || !row.noAutoMove)
  );
}

/**
 * Whether an account is the runtime's main one, judged by its folder (the main
 * row, its alias, or any row on Main's folder; DOR-3591 M1), which no automatic
 * pick for agent work lands on: an agent's own seat move (DOR-3145) or a scheduled run
 * moving off a spent account (DOR-5097).
 *
 * @param row - The ranked account.
 */
export function isMainAccount(
  row: Pick<RankedAccount, 'id' | 'isDefault' | 'mainSignIn'>
): boolean {
  return row.isDefault === true || row.mainSignIn === true || row.id === IMPLICIT_ACCOUNT_ID;
}

/**
 * Whether an account can take a moved seat now: the turn account rule's own
 * filter for who may be picked (`mayPickAccount`, DOR-5190): eligible, not
 * nearly out, and not the main sign-in unless `mainForAgents` allows it.
 *
 * @param row - The ranked account.
 * @param mainForAgents - Whether the main sign-in may be picked: `true` for a
 *   person's own choice, the person's setting for an agent's or DorkOS's.
 *   Required, so no caller reaches the main sign-in by leaving it out.
 */
export function canTakeWork(row: RankedAccount, mainForAgents: boolean): boolean {
  // Sign-in is judged where the pick is made (a person may choose a signed-out
  // account, nothing picks one on its own), so it is left out of the room here.
  const { signedOut: _signedOut, ...signedIn } = row;
  return mayPickAccount(accountFactOf(signedIn, 0), { mainForAgents });
}

/**
 * Whether an agent may be put on this account as its standing default, on a
 * person's yes (DOR-3591). The same filter every pick reads, {@link reseatCandidates}
 * then `mayPickAccount`: the same runtime, never DorkOS credits or the main sign-in
 * unless `mainForAgents` (both judged by folder), never one kept out of automatic
 * moves, not allowed in the project, or whose sign-in needs a look. Room does not
 * count: a default waits for its account, so one that is out or signed out may be
 * proposed and its card says so.
 *
 * @param row - The ranked account.
 * @param runtime - The agent's runtime once the change lands.
 * @param mainForAgents - The person's `runtimes.agentsUseMainSignIn`.
 */
export function mayStandOn(row: RankedAccount, runtime: string, mainForAgents: boolean): boolean {
  if (reseatCandidates([row], runtime).length === 0) return false;
  return mayPickAccount({ ...accountFactOf(row, 0), room: 'ok' }, { mainForAgents });
}

/** When an out or nearly-out account is usable again, or `null` when unknown. */
function usableAgainAt(usage: AccountUsage): string | null {
  if (usage.state === 'limited') return usage.limit?.resetsAt ?? null;
  const times = usage.windows
    .filter(
      (w) =>
        (WATCHED_WINDOWS as readonly string[]).includes(w.key) &&
        w.usedPct !== null &&
        w.usedPct >= NEARLY_OUT_PCT
    )
    .map((w) => w.resetsAt);
  // A nearly-out account is usable again only once EVERY full window resets.
  if (times.some((t) => t === null)) return null;
  return (times as string[]).sort().at(-1) ?? null;
}

/**
 * Pick the account a seat moves to. An account kept out of automatic moves, or
 * last seen signed out (DOR-4439), is never picked, however much room it has,
 * unless `opts.keptOut` says a person named it.
 *
 * @param ranking - Core's ranking for the folder's project, best first.
 * @param seat.runtime - The seat's runtime; a move never crosses runtimes.
 * @param seat.currentAccountId - The account the seat runs on now, or `null` when unknown.
 * @param opts.keptOut - `true` only when a person named the one account in `ranking`.
 * @param opts.mainForAgents - Whether the main sign-in may be picked: `true` for a person's own
 *   move, the person's `runtimes.agentsUseMainSignIn` for an agent's or DorkOS's. Required, so
 *   no caller reaches the main sign-in by leaving it out.
 * @returns The account to move to; or, when none qualifies, the earliest time
 *   any account the move could use (the seat's own included) is usable again,
 *   `null` when no reset time is known.
 */
export function pickReseatAccount(
  ranking: readonly RankedAccount[],
  seat: { runtime: string; currentAccountId: string | null },
  opts: {
    keptOut?: boolean;
    signinHealthy?: (root: string) => boolean;
    mainForAgents: boolean;
  }
): ReseatPick {
  const candidates = reseatCandidates(ranking, seat.runtime, opts);
  const account = candidates.find(
    (row) =>
      row.id !== seat.currentAccountId &&
      canTakeWork(row, opts.mainForAgents) &&
      (opts.keptOut === true || mayAutoPick(row))
  );
  if (account) return { kind: 'move', account };
  const resets = candidates
    .map((row) => usableAgainAt(row.usage))
    .filter((at): at is string => at !== null)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return { kind: 'none', earliestResetAt: resets[0] ?? null };
}

/**
 * The share of its 5-hour or weekly window an account may have used and still
 * take an agent's chat that ran out of usage: below this, so the move does
 * not land on an account about to run out too.
 *
 * @internal Exported for testing.
 */
export const AGENT_MOVE_MAX_USED_PCT = 80;

/** What {@link pickAgentChatAccount} reads besides the ranking. */
export interface AgentChatMoveRules {
  /** The account the chat ran out on, never picked. */
  limitedAccountId: string | null;
  /** Whether the main sign-in may take agent work (`runtimes.agentsUseMainSignIn`). */
  mainForAgents: boolean;
  /** Whether a person let agents pick this account (its row's `agentsMayPick`). */
  agentsMayPick: (accountId: string) => boolean;
  /** Whether a Claude Code folder's sign-in may be picked; the folder's own check by default. */
  signinHealthy?: (root: string) => boolean;
}

/**
 * The account an agent's chat that ran out of usage moves to by itself
 * (`session/fleet/auto-handoff.ts`): the seat move's own pick
 * ({@link pickReseatAccount}, so never credits, a folder that bills per token,
 * one kept out of automatic moves or not allowed in the project, one out,
 * nearly out or signed out, or the main sign-in unless `mainForAgents`), from
 * the accounts a person let agents pick that have used less than
 * {@link AGENT_MOVE_MAX_USED_PCT} of their windows. Unmeasured usage is still
 * worth trying.
 *
 * @param ranking - Core's ranking for the folder's project, best first.
 * @param rules - The chat's own account and the person's settings.
 * @returns The account's id, or `null` when none may take it.
 */
export function pickAgentChatAccount(
  ranking: readonly RankedAccount[],
  rules: AgentChatMoveRules
): string | null {
  const open = ranking.filter((row) => {
    const used = highestUsedPct(row.usage);
    return rules.agentsMayPick(row.id) && (used === null || used < AGENT_MOVE_MAX_USED_PCT);
  });
  const pick = pickReseatAccount(
    open,
    { runtime: 'claude-code', currentAccountId: rules.limitedAccountId },
    {
      mainForAgents: rules.mainForAgents,
      ...(rules.signinHealthy ? { signinHealthy: rules.signinHealthy } : {}),
    }
  );
  return pick.kind === 'move' ? pick.account.id : null;
}

/**
 * An account's room, as the turn account rule reads it (DOR-5190): signed out
 * (or not usable for its sign-in), out, nearly out, unmeasured or fine.
 *
 * @param row - The ranked account.
 */
export function accountRoomOf(row: RankedAccount): AccountRoom {
  if (row.signedOut === true) return 'signed-out';
  if (row.usage.state === 'limited') return 'out';
  // Not eligible for a reason other than its limit: its sign-in cannot take work.
  if (!row.eligible) return 'signed-out';
  if (nearlyOut(row.usage)) return 'nearly-out';
  return row.usage.state === 'unknown' ? 'unknown' : 'ok';
}

/**
 * Whether an account is out only on windows that stop one model: every full
 * window is a per-model one, and no account-wide cap (a spend cap, a credits
 * or rate-limit signal, the 5-hour or weekly window) is reached.
 */
function outOnOneModel(usage: AccountUsage): boolean {
  if (usage.state !== 'limited') return false;
  const { spend } = usage;
  if (spend !== null && spend.limitUsd !== null && spend.costUsd >= spend.limitUsd) return false;
  const full = usage.windows.filter((w) => w.status === 'rejected' || (w.usedPct ?? 0) >= 100);
  return full.length > 0 && full.every((w) => stopsOneModel(w.key));
}

/**
 * A ranked account as plain data for the turn account rule.
 *
 * @param row - The ranked account.
 * @param liveRuns - How many turns run on it now.
 */
export function accountFactOf(row: RankedAccount, liveRuns: number): AccountFact {
  return {
    id: row.id,
    label: row.label,
    main: isMainAccount(row),
    room: accountRoomOf(row),
    usableAgainAt: usableAgainAt(row.usage),
    ...(outOnOneModel(row.usage) ? { outOnOneModel: true as const } : {}),
    liveRuns,
    // Credits and metered spend bill per token; a folder's own settings are
    // judged where candidates are read (`reseatCandidates`).
    subscription:
      row.id !== CREDITS_ACCOUNT_ID && row.creditsFolder !== true && row.usage.spend === null,
  };
}

/**
 * The accounts a turn on this runtime could move to, best first, as plain
 * data: {@link reseatCandidates} (never credits, never kept out, never one the
 * project does not allow, never one whose sign-in is unhealthy), without one
 * last seen signed out, without one billed per turn (its ledger holds metered
 * spend: an automatic move never lands on anything that bills, DOR-3248), and
 * without the run's own. An account that is out
 * stays in the list, so the rule can say when the soonest is usable again.
 *
 * @param ranking - Core's ranking for the folder's project, best first.
 * @param runtime - The run's runtime.
 * @param currentId - The account the run would use.
 * @param liveRunsOn - How many turns run on an account now.
 * @param opts.signinHealthy - Whether a Claude Code folder's sign-in may be picked
 *   (the forced-limit seam's test world answers for its own folders).
 */
export function moveTargetFacts(
  ranking: readonly RankedAccount[],
  runtime: string,
  currentId: string,
  liveRunsOn: (accountId: string) => number,
  opts: { signinHealthy?: (root: string) => boolean } = {}
): AccountFact[] {
  return reseatCandidates(ranking, runtime, opts)
    .filter((row) => row.id !== currentId && row.signedOut !== true && row.usage.spend === null)
    .map((row) => accountFactOf(row, liveRunsOn(row.id)));
}
