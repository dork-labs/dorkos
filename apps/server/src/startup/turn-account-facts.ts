/**
 * What this Mac's computer face answers when the space side asks about the
 * accounts a run could use (DOR-5190): the account the run would use, its
 * room, and the accounts it could move to, as plain data
 * (`@dorkos/shared/turn-account`).
 *
 * Composed here from the folders that own each answer: the folder's project
 * and core's own ranking (`core/usage`), the launch ladder's pick for a chat
 * that has not started (`runtimes/claude-code/launch-account-check.ts`), the
 * account a started chat keeps (the runtime's settled account), and the room
 * and candidate rules a seat's move already reads (`rooms/reseat`). A
 * composition root: it may import every side.
 *
 * Only Claude Code has accounts to move between today; any other runtime, an
 * account core does not rank, DorkOS credits, a working folder whose settings
 * bill per token and anything that cannot be read answer "nothing known", so
 * the run stays where it was going.
 *
 * @module startup/turn-account-facts
 */
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import {
  NO_ACCOUNT_LEDGER,
  type ResolvedAccountFactsQuestion,
  type TurnAccountFacts,
} from '@dorkos/shared/turn-account';
import { logger } from '../lib/logger.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { projectOfFolder } from '../services/core/usage/account-eligibility.js';
import { coreRanking } from '../services/core/usage/account-ranking.js';
import { accountFactOf, moveTargetFacts } from '../services/rooms/reseat/reseat-accounts.js';
import { checkClaudeLaunchAccount } from '../services/runtimes/claude-code/launch-account-check.js';
import { launchBillsOwnPlan } from '../services/runtimes/claude-code/messaging/launch/launch-billing.js';

/** The runtime this reads accounts for. */
const RUNTIME = 'claude-code';

/** What the Claude Code runtime answers about a chat's own account. */
interface SettledAccountReader {
  hasSettledAccount(sessionId: string, projectDir: string): Promise<boolean>;
  accountRootForSession(sessionId: string, projectDir: string): Promise<string | null>;
}

function readsSettledAccount(runtime: unknown): runtime is SettledAccountReader {
  const reader = runtime as Partial<SettledAccountReader> | null;
  return (
    typeof reader?.hasSettledAccount === 'function' &&
    typeof reader.accountRootForSession === 'function'
  );
}

/**
 * The facts for one run. Never throws: anything it cannot read answers
 * "nothing known".
 *
 * @param question - The run's chat, runtime, folder and hinted account.
 * @param liveRunsOn - How many turns this computer runs on an account now.
 */
export async function readTurnAccountFacts(
  question: ResolvedAccountFactsQuestion,
  liveRunsOn: (accountId: string) => number
): Promise<TurnAccountFacts> {
  if (question.runtime !== RUNTIME || !runtimeRegistry.has(RUNTIME)) return NO_ACCOUNT_LEDGER;
  const runtime = runtimeRegistry.get(RUNTIME);
  if (!readsSettledAccount(runtime)) return NO_ACCOUNT_LEDGER;
  try {
    // A working folder whose settings bill per token (an API key, a key helper,
    // another endpoint) bills every account the same way: nothing is known, so
    // no move lands on anything that bills (DOR-3248).
    if (!launchBillsOwnPlan({ cwd: question.cwd })) return NO_ACCOUNT_LEDGER;
    const project = await projectOfFolder(question.cwd);
    const ranking = coreRanking(RUNTIME, project);
    const chatOpen = await runtime.hasSettledAccount(question.sessionId, question.cwd);
    let currentId: string | undefined;
    if (chatOpen) {
      const root = await runtime.accountRootForSession(question.sessionId, question.cwd);
      currentId = ranking.find((row) => root !== null && row.usage.path === root)?.id;
    } else {
      const launch = await checkClaudeLaunchAccount({
        cwd: question.cwd,
        hintId: question.accountHint,
        project,
      });
      // Credits are only ever a person's pick, and never move onto a sign-in.
      if (launch.ok && launch.accountId !== CREDITS_ACCOUNT_ID) currentId = launch.accountId;
    }
    const current = ranking.find((row) => row.id === currentId);
    if (!current) return NO_ACCOUNT_LEDGER;
    return {
      ledger: true,
      chatOpen,
      current: accountFactOf(current, liveRunsOn(current.id)),
      others: moveTargetFacts(ranking, RUNTIME, current.id, liveRunsOn),
    };
  } catch (err) {
    logger.warn('[turn-account] could not read the run’s accounts; it runs where it was going', {
      sessionId: question.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NO_ACCOUNT_LEDGER;
  }
}
