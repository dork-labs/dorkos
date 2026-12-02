/**
 * Which account a beat turn runs on, so beats keep running when an account runs
 * out (they used to stall overnight there). The decision is the turn account
 * rule's (DOR-5190, `runs/turn-account.ts`), asked through the space face
 * before the beat starts (`SpaceTurnPort.previewAccount`):
 *
 * - **stay**: the beat chat's account has room (or nobody knows yet): run there.
 * - **move**: it is out, or the chat's last turn ran into a limit, and another
 *   account can take the work: start a fresh beat chat, on that account, which
 *   admission then confirms. A beat chat holds no conversation the next beat
 *   needs (every beat carries its whole prompt), so nothing is carried.
 * - **none**: no account can take it: the beat skips instead of waiting, so what
 *   it gathered is looked at again at the next beat.
 *
 * A skip says why once for each run of bad luck (an "episode": the same reset,
 * the same reason), not on every beat: the first skipped beat of an episode
 * leaves the line, and the ones after it in that episode leave none.
 *
 * @module services/heartbeats/accounts/beat-accounts
 */
import type { AccountPreview, SpaceTurnPort } from '../../runs/index.js';
import { usageLimitNow, storedUsageLimit } from '../../rooms/notices/usage-limit.js';

/** The agent an account is decided for. */
export interface BeatAccountAgent {
  id: string;
  runtime: string;
  projectPath: string;
}

/** How the beat loop asks where a beat turn runs. */
export interface BeatAccounts {
  /**
   * What the account rule would do for a beat in this chat. Never throws:
   * anything it cannot read answers `stay`.
   *
   * @param agent - The agent.
   * @param sessionId - The beat chat it would run in.
   * @param opts.afterLimit - The chat's last turn just ran into a usage limit,
   *   so its account counts as out whatever the usage cache says.
   */
  preview(
    agent: BeatAccountAgent,
    sessionId: string,
    opts: { afterLimit: boolean }
  ): Promise<AccountPreview>;
  /** Whether this chat's last turn ran into a usage limit that has not reset yet. */
  hitLimit(sessionId: string): boolean;
  /**
   * Whether a skip for want of an account starts a new episode for this agent,
   * so its line is said. A beat that runs ends the episode.
   *
   * @param agentId - The agent.
   * @param outlook - The skip's outlook, `null` when the beat ran.
   */
  newEpisode(agentId: string, outlook: Extract<AccountPreview, { kind: 'none' }> | null): boolean;
}

/**
 * The production port, over the space face.
 *
 * @param door - The space face, once the run record is wired.
 * @param folderOf - The folder a turn of the agent stands in. Handed in by the
 *   heartbeats wiring, one of the few places allowed to resolve it (the
 *   one-resolution-per-turn guard in `resolve-session-cwd.subagent.test.ts`).
 */
export function createBeatAccounts(
  door: () => SpaceTurnPort | undefined,
  folderOf: (agentPath: string) => Promise<string>
): BeatAccounts {
  const episodes = new Map<string, string>();
  return {
    async preview(agent, sessionId, opts) {
      const face = door();
      if (!face) return { kind: 'stay' };
      try {
        return await face.previewAccount({
          sessionId,
          agentId: agent.id,
          runtime: agent.runtime,
          cwd: await folderOf(agent.projectPath),
          pinned: false,
          afterLimit: opts.afterLimit,
          freshChat: true,
        });
      } catch {
        return { kind: 'stay' };
      }
    },
    hitLimit(sessionId) {
      return usageLimitNow(storedUsageLimit, sessionId) !== null;
    },
    newEpisode(agentId, outlook) {
      if (outlook === null) {
        episodes.delete(agentId);
        return false;
      }
      const key = `${outlook.until ?? ''}|${outlook.onlyMainHadRoom}`;
      if (episodes.get(agentId) === key) return false;
      episodes.set(agentId, key);
      return true;
    },
  };
}
