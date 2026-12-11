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
import { configManager } from '../services/core/config-manager.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  projectOfFolder,
  type EligibilityConfigReader,
} from '../services/core/usage/account-eligibility.js';
import { coreRanking } from '../services/core/usage/account-ranking.js';
import { getAccountUsageStore } from '../services/core/usage/current-usage-store.js';
import {
  accountFactOf,
  moveTargetFacts,
  pickAgentChatAccount,
} from '../services/rooms/reseat/reseat-accounts.js';
import type { StoredSessionLimit } from '../services/session/fleet/session-limit-store.js';
import {
  testWorldAccountOf,
  testWorldRan,
  testWorldRanking,
} from '../services/rooms/reseat/test-account-world.js';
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

/** The test runtime's type: its chats stand in for Claude Code's under a test world. */
const TEST_RUNTIME = 'test-mode';

/** Whether a run on this runtime reads the test world's accounts, when one is set. */
function worldRuntime(runtime: string): boolean {
  return runtime === RUNTIME || runtime.startsWith(TEST_RUNTIME);
}

/**
 * The facts under the forced-limit seam's test world (DOR-3143, test runtime
 * only): its accounts, in its order, stand in for Claude Code's, a session
 * bills the account its first launch was hinted onto, and a session a turn ran
 * on is an open chat. `undefined` with no world, which is always so outside the
 * test runtime.
 *
 * @param sessionId - The run's chat.
 * @param liveRunsOn - How many turns this computer runs on an account now.
 */
function testWorldFacts(
  sessionId: string,
  liveRunsOn: (accountId: string) => number
): TurnAccountFacts | undefined {
  const ranking = testWorldRanking();
  if (!ranking) return undefined;
  const current = ranking.find((row) => row.id === testWorldAccountOf(sessionId));
  if (!current) return NO_ACCOUNT_LEDGER;
  return {
    ledger: true,
    chatOpen: testWorldRan(sessionId),
    current: accountFactOf(current, liveRunsOn(current.id)),
    others: moveTargetFacts(ranking, RUNTIME, current.id, liveRunsOn, {
      signinHealthy: (root) => ranking.some((row) => row.usage.path === root),
    }),
  };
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
  // Under the test world a test-runtime chat stands in for a Claude Code one,
  // since the world's accounts are Claude Code's (as the seat mover reads it).
  const world = worldRuntime(question.runtime)
    ? testWorldFacts(question.sessionId, liveRunsOn)
    : undefined;
  if (world) return world;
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

/** Where {@link agentChatMoveTarget} reads the settings and a working folder's billing. */
export interface AgentChatMoveEnv {
  /** The settings: the account rules and `runtimes.agentsUseMainSignIn`. */
  config: EligibilityConfigReader;
  /** Whether a launch in this working folder is proved to bill each account's own plan. */
  billsOwnPlan: (cwd: string) => boolean;
}

/**
 * The account an agent's chat that ran out of usage moves to now
 * (`session/fleet/auto-handoff.ts`), read from core's own ranking for the
 * folder's project and the person's settings ({@link pickAgentChatAccount}),
 * so a move never waits on a mini app. A working folder whose settings bill
 * per token moves nowhere (DOR-3248). Never throws: anything unreadable
 * answers `null`.
 *
 * @param stored - The chat's stored limit: its folder and the account it ran out on.
 * @param env - Where the settings and a folder's billing are read; this Mac's by default.
 */
export async function agentChatMoveTarget(
  stored: Pick<StoredSessionLimit, 'cwd' | 'limit'>,
  env: AgentChatMoveEnv = {
    config: configManager,
    billsOwnPlan: (cwd) => launchBillsOwnPlan({ cwd }),
  }
): Promise<string | null> {
  try {
    const cwd = stored.cwd ?? '';
    if (cwd !== '' && !env.billsOwnPlan(cwd)) return null;
    const project = await projectOfFolder(cwd);
    const accounts = getAccountUsageStore()?.listAccounts(RUNTIME) ?? [];
    const runtimes = env.config.get('runtimes') as { agentsUseMainSignIn?: unknown } | undefined;
    return pickAgentChatAccount(coreRanking(RUNTIME, project, env.config), {
      limitedAccountId: stored.limit.accountId,
      mainForAgents: runtimes?.agentsUseMainSignIn === true,
      agentsMayPick: (id) =>
        accounts.some((account) => account.id === id && account.routable && account.agentsMayPick),
    });
  } catch (err) {
    logger.warn('[turn-account] could not pick an account for a chat out of usage', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * The signals that an account may have room again, each returning its stop:
 * a new usage reading, and a change to the runtimes settings (an account
 * opened to agents, the main sign-in let in).
 */
export function accountRoomSignals(): Array<(onChange: () => void) => () => void> {
  return [
    (onChange) => getAccountUsageStore()?.onChange(onChange) ?? (() => undefined),
    (onChange) =>
      configManager.onChange((change) => {
        if (change.sections.includes('runtimes')) onChange();
      }),
  ];
}
