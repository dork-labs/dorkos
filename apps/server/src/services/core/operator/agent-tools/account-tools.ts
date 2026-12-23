/**
 * The two account tools' handlers and words: `accounts_usage`, how much of
 * each account DorkOS runs work on is used (spec `claude-account-fleet` D2),
 * and `accounts_probe`, which reads one idle Claude account's usage without
 * running a turn (D3). The capabilities in `./account-agent-capabilities.ts`
 * run them (spec `computer-side-starts-alone` §5.1, C9b). They left Claude
 * Code's folder: Claude's probe, the usage store and the turn's marks come
 * through `AgentToolDeps.coreReach` (`./core-tool-reach.ts`), and with nothing
 * wired both refuse.
 *
 * @module services/core/operator/agent-tools/account-tools
 */
import { z } from 'zod';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { AgentToolDeps, TaskProvenanceResolver } from '../../agent-tool-kit/agent-tool-kit.js';
import { jsonContent, structuredJsonContent } from '../../agent-tool-kit/agent-tool-kit.js';
import type { CoreToolReach } from './core-tool-reach.js';
import type { KitReads } from './kit-reads.js';

/**
 * Refused in a turn that read words DorkOS cannot vouch for (a network sign-in's
 * hold), ceiling or not (Security on #3201, DOR-3289): the
 * answer carries account ids, plan, credits and spend, and the turn could post
 * it where the stranger reads. Read from the turn's own record: its mark or its outside-words
 * note (`turnReadOutsideWords`).
 *
 * Not in a chat set to Full autonomy (DOR-3412): there the mark refuses nothing
 * and the read runs, with one Activity line saying a marked turn made it. Usage
 * holds no token or key, so it is none of the three refusals Full keeps.
 */
export const MARKED_TURN_REFUSAL = {
  error: 'This turn read words from outside your team, so it can’t read account usage.',
  code: 'MARKED_TURN',
};

/**
 * Whether the calling turn is refused for its mark: marked, in a session, and in a chat that is
 * not set to Full. A marked call in a Full chat runs, and writes the Activity line here.
 *
 * @param reach - The turn's marks and the Full check, handed in.
 * @param resolveProvenance - The calling session and agent, in a session.
 * @param action - The tool's name and title, for the Activity line.
 */
export function refusedForMark(
  reach: CoreToolReach,
  resolveProvenance: TaskProvenanceResolver | undefined,
  action: { actionId: string; title: string }
): boolean {
  if (!resolveProvenance) return false;
  const p = resolveProvenance();
  // A session caller with neither a chat nor a verified agent: nothing vouches for it, and no
  // chat of its can be set to Full, so it is refused as a marked turn is (Security on C9b-6).
  if (!p.sessionId && !p.agentPath) return true;
  // The outside-words note counts as the mark does (DOR-4587).
  if (!reach.turnReadOutsideWords(p.sessionId, p.agentPath)) return false;
  const runs = reach.markedTurnRunsAtFull({
    ...action,
    ...(p.agentPath ? { agentPath: p.agentPath } : {}),
    ...(p.sessionId ? { sessionId: p.sessionId } : {}),
  });
  // Refused for the mark: on the record (spec `fewer-asks` §5.3).
  if (!runs) reach.recordMarkRefused?.(p, action.actionId, 'accounts');
  return !runs;
}

/** One account `accounts_usage` puts first, because it needs a look. */
interface UsageAttention {
  /** The registry id, or `null` for an unregistered folder. */
  accountId: string | null;
  label: string | null;
  runtime: AccountUsage['runtime'];
  /**
   * `limited`: out of usage. `usage-unknown`: a plan window it had a reading for
   * can't be read now, as urgent as out. `never-read`: nothing was ever read
   * (an API-key account, or one not used yet), so there is nothing to alert on.
   */
  reason: 'limited' | 'usage-unknown' | 'never-read';
  /** For `usage-unknown`: the earliest moment a plan window went unknown. `null` otherwise. */
  since: string | null;
}

/**
 * The accounts that need a look, out ones first (DOR-4620). A plan window that
 * went unreadable is listed as loudly as an out account, so nobody reads it as
 * 0%. An account never read at all comes last, under its own reason, so a check
 * that alerts on unknown usage doesn't fire on it every beat.
 *
 * @param accounts - Every account's usage.
 * @internal Exported for testing.
 */
export function usageAttention(accounts: readonly AccountUsage[]): UsageAttention[] {
  const order = { limited: 0, 'usage-unknown': 1, 'never-read': 2 } as const;
  const rows: UsageAttention[] = [];
  for (const a of accounts) {
    const who = { accountId: a.accountId, label: a.label, runtime: a.runtime };
    const since = a.unknown?.map((w) => w.since).sort()[0];
    if (a.state === 'limited') rows.push({ ...who, reason: 'limited', since: null });
    else if (since) rows.push({ ...who, reason: 'usage-unknown', since });
    else if (a.state === 'unknown') rows.push({ ...who, reason: 'never-read', since: null });
  }
  return rows.sort((x, y) => order[x.reason] - order[y.reason]);
}

/**
 * Handler for `accounts_usage`: every account of every runtime, from the usage
 * store's memory, with the ones that need a look first in `attention`. A window
 * with no current reading is left out of `windows` and named in `unknown`, and
 * an account with nothing to go on reads `unknown`, never zero.
 *
 * @param marked - Whether the calling turn is refused for its mark (marked, below Full).
 */
async function handleAccountsUsage(reach: CoreToolReach, marked = false) {
  if (marked) return jsonContent(MARKED_TURN_REFUSAL, true);
  const store = reach.accountUsageStore();
  if (!store) return jsonContent({ error: 'Account usage is not available yet.' }, true);
  const accounts = store.list();
  return structuredJsonContent({ attention: usageAttention(accounts), accounts });
}

/**
 * Handler for `accounts_probe`: read one Claude account's usage by booting the
 * CLI on an idle prompt, with no turn. An unknown id is an error; a probe that
 * could not read anything says so in `probe` and records nothing.
 *
 * @param reach - Claude's probe, handed in.
 * @param args - The tool input.
 * @param args.account - A registry id, or `default`.
 * @param marked - Whether the calling turn is refused for its mark (marked, below Full).
 * @param read - The kit runner's read of the account, when the call reads there.
 */
async function handleAccountsProbe(
  reach: CoreToolReach,
  args: { account: string },
  marked = false,
  read?: KitReads['readAccountProbe']
) {
  if (marked) return jsonContent(MARKED_TURN_REFUSAL, true);
  try {
    // The computer reads through the kit runner; the home writes what it read.
    const result = read
      ? await reach.probeAccount(args.account, { read })
      : await reach.probeAccount(args.account);
    return jsonContent(result);
  } catch (err) {
    const refusal = reach.accountProbeRefusal(err);
    if (refusal !== undefined) return jsonContent({ error: refusal }, true);
    throw err;
  }
}

/** `accounts_usage`'s description, which the model reads. */
export const ACCOUNTS_USAGE_DESCRIPTION =
  "Read how much of each account DorkOS runs work on is used: every runtime's accounts " +
  "(registered ones, plus this computer's own sign-in as `default` when it is not " +
  'registered), each with its usage windows (used percent, reset time, status), a state ' +
  '(ok, warning, limited, unknown) and the window that limited it, if any. From memory, ' +
  'so it is cheap. Unknown is never reported as 0%. `attention` lists first the accounts ' +
  'that need a look: `limited` (out of usage), then `usage-unknown` (usage that could be ' +
  'read before and cannot now, with `since` saying when), then `never-read` (nothing ever ' +
  'read, such as an API-key account). Treat `usage-unknown` as urgently as a full account: ' +
  'it may be full.';

/** `accounts_probe`'s description, which the model reads. */
export const ACCOUNTS_PROBE_DESCRIPTION =
  "Check one Claude account's usage without running a turn: starts Claude Code on that " +
  "account's own folder with nothing to answer, asks it for its usage, and closes it, so " +
  'nothing is billed and no transcript is left. Use it for an account that reads unknown ' +
  '(nobody has worked on it lately). Returns the account (as the account usage tool lists it) ' +
  'and `probe`: ok (new readings recorded), unavailable (the account runs on an API key ' +
  'or a cloud platform, not a Claude plan, so it has no plan limits), failed (nothing recorded, with a reason) or throttled ' +
  '(an account is probed at most once a minute).';

/** `accounts_probe`'s input. */
export const ACCOUNTS_PROBE_INPUT = {
  account: z
    .string()
    .min(1)
    .describe(
      "The account's id, as the account usage tool lists it, or `default` for this computer's sign-in."
    ),
};

/** What an account handler answers when nothing was wired for it to reach. */
const UNWIRED = {
  error: 'The account tools have nothing wired to reach.',
  code: 'ACCOUNTS_UNWIRED',
};

/**
 * Run `accounts_usage` for one call.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param resolveProvenance - The calling session and agent, in a session; absent
 *   on the sessionless external server, which has no turn to be marked.
 */
export async function runAccountsUsage(
  deps: AgentToolDeps,
  resolveProvenance?: TaskProvenanceResolver
) {
  const reach = deps.coreReach;
  if (!reach) return jsonContent(UNWIRED, true);
  const marked = refusedForMark(reach, resolveProvenance, {
    actionId: 'accounts_usage',
    title: 'Read account usage',
  });
  return handleAccountsUsage(reach, marked);
}

/**
 * Run `accounts_probe` for one call.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param args - The tool input.
 * @param resolveProvenance - The calling session and agent, in a session.
 * @param read - The kit runner's read of the account, when the call reads there.
 */
export async function runAccountsProbe(
  deps: AgentToolDeps,
  args: { account: string },
  resolveProvenance?: TaskProvenanceResolver,
  read?: KitReads['readAccountProbe']
) {
  const reach = deps.coreReach;
  if (!reach) return jsonContent(UNWIRED, true);
  const marked = refusedForMark(reach, resolveProvenance, {
    actionId: 'accounts_probe',
    title: 'Check account usage',
  });
  return handleAccountsProbe(reach, args, marked, read);
}
