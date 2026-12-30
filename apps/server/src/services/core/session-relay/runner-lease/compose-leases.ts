/**
 * This computer's runner leases, tied to what their end stops (spec
 * `space-computer-contract` §9, step W18): one composition for the full
 * server's dialer and the computer entry's alike.
 *
 * @module services/core/session-relay/runner-lease/compose-leases
 */
import { logger } from '../../../../lib/logger.js';
import type { AgentSyncServer } from '../agent-sync/agent-sync-server.js';
import { homeKeyOf, type RelayPin } from '../pin-store.js';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import { chatEnder } from './end-chats.js';
import { RunnerLeases, type LeaseEnd, type RunnerLeasesDeps } from './runner-leases.js';

/** What a lease's end reaches, each read when it is needed. */
export interface LeaseHolders {
  /** The copies of its agents' facts: where each agent's folder is. */
  agents(): Pick<AgentSyncServer, 'agentRootOf' | 'useLeases'>;
  /** The signed rules copies. */
  rules(): Pick<ComputerRules, 'dropAgent' | 'holdsCopyOf'>;
  /**
   * End every chat under a folder on each runtime here; whether none is left.
   * `undefined` when there are no runtimes yet, which counts as one that may be.
   */
  endChatsUnder(folder: string, stopped: (chats: number) => void): Promise<boolean> | undefined;
}

/**
 * Make the leases: which agents this computer may run now, by its own clock.
 * When one ends here, in the same tick, every copy of that agent is dropped
 * and every chat under its folder is ended on each runtime here; why is
 * logged, and told to the home when this computer decided it
 * (`lease-ends.ts`). A remove gives a lease up only when no copy of the agent
 * is held, and says so only once those chats have ended.
 *
 * @param holders - See {@link LeaseHolders}.
 * @param reads - What the leases read; this process's own clock and timers by default.
 */
export function composeRunnerLeases(
  holders: LeaseHolders,
  reads: RunnerLeasesDeps = {}
): RunnerLeases {
  const leases = new RunnerLeases(reads);
  const endChats = chatEnder<LeaseEnd>(async (agentId, why) => {
    const asked = why === 'released' || why === 'cleared';
    const tellHome = asked ? undefined : leases.stopped.counter(why);
    const stopped = (chats: number): void => {
      if (chats < 1) return;
      logger.info('[SessionRelay] Ended an agent’s chats with its runner lease', { why, chats });
      tellHome?.(chats);
    };
    const root = holders.agents().agentRootOf(agentId);
    return (root && (await holders.endChatsUnder(root, stopped))) || false;
  });
  leases.onLapse((agentId, why) => {
    holders.rules().dropAgent(agentId);
    void endChats(agentId, why);
  });
  holders.agents().useLeases({
    releaseIfIdle: async (agentId) => {
      if (holders.rules().holdsCopyOf(agentId)) return false;
      leases.release(agentId);
      return endChats(agentId, 'released');
    },
  });
  return leases;
}

/**
 * The pin's home, as one key the leases follow: a new one, or none, ends them (C12).
 *
 * @param leases - This computer's leases.
 * @param pin - The pin the dialer may use now, or `null`.
 * @returns The same pin.
 */
export function leasesFollowPin(leases: RunnerLeases, pin: RelayPin | null): RelayPin | null {
  leases.homeIs(pin && homeKeyOf(pin));
  return pin;
}
