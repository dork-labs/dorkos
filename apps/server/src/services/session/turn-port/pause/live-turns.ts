/**
 * The turns this computer is running, so a pause can stop them (spec
 * `computer-side-starts-alone` §5.6, C17). The runtime seam's hold tracks each
 * turn it lets through until it ends; a pause stops every one standing in the
 * paused agent's home.
 *
 * It also remembers, for a while after a turn ends, which home a session's
 * turn ran as, so a pause still finds a session dispatched AS an agent from a
 * folder that is not that agent's home. A home comes only from the agent facts
 * port (C18); this module reads nothing from the space side.
 *
 * @module services/session/turn-port/pause/live-turns
 */
import { homeOf, turnAgentOf } from '@dorkos/shared/agent-facts';
import type { TurnAgentOpts } from '@dorkos/shared/verify-chat-agent';
import { logger } from '../../../../lib/logger.js';
import { sessionAgentFacts } from '../agent-facts.js';

/** A turn that is running right now, so a pause can stop it. */
export interface LiveTurn {
  /** The session it runs in. */
  sessionId: string;
  /** The turn's options, read only when a pause asks whose turn it is. */
  opts: TurnAgentOpts;
  /** End it. Answers the runtime's receipt; only an acknowledged stop counts. */
  interrupt: () => Promise<{ outcome: string }>;
  /**
   * Set by a pause whatever the runtime answered. A turn still launching (its
   * runtime awaiting a sign-in or a settings read) answers `not-running`, so
   * the hold reads this at its next event and ends the turn itself.
   */
  stopRequested?: boolean;
}

/**
 * How many sessions the hold remembers the home of after their turn ended, so
 * a pause can still find a session whose folder is not the agent's home. The
 * oldest is forgotten first.
 */
const REMEMBERED_SESSIONS = 2_000;

const liveTurns = new Set<LiveTurn>();
const sessionHomes = new Map<string, string>();

/** The home a turn runs as, from the facts port; `undefined` when it names none. */
function homeOfTurn(opts: TurnAgentOpts): string | undefined {
  try {
    return homeOf(sessionAgentFacts().home(opts?.cwd, turnAgentOf(opts)));
  } catch {
    return undefined;
  }
}

/**
 * Remember a running turn until it ends, so a pause can stop it, and which
 * home its session ran as, so a pause can find the session after.
 *
 * @param turn - The turn.
 * @returns Forget it.
 */
export function trackTurn(turn: LiveTurn): () => void {
  liveTurns.add(turn);
  const home = homeOfTurn(turn.opts);
  if (home !== undefined) {
    sessionHomes.delete(turn.sessionId);
    sessionHomes.set(turn.sessionId, home);
    if (sessionHomes.size > REMEMBERED_SESSIONS) {
      const oldest = sessionHomes.keys().next().value;
      if (oldest !== undefined) sessionHomes.delete(oldest);
    }
  }
  return () => {
    liveTurns.delete(turn);
  };
}

/**
 * The home a session's last tracked turn ran as, or `undefined` when this
 * computer has not seen one.
 *
 * @param sessionId - The session.
 */
export function rememberedHomeOf(sessionId: string): string | undefined {
  return sessionHomes.get(sessionId);
}

/**
 * Stop every running turn standing in one home. Answers the sessions whose
 * stop the runtime acknowledged: a stop that failed, or found nothing running,
 * is not counted.
 *
 * @param home - The paused agent's home.
 */
export async function stopLiveTurnsOf(home: string): Promise<Set<string>> {
  const mine = [...liveTurns].filter(
    (turn) => (sessionHomes.get(turn.sessionId) ?? homeOfTurn(turn.opts)) === home
  );
  const stopped = new Set<string>();
  for (const turn of mine) turn.stopRequested = true;
  await Promise.all(
    mine.map(async (turn) => {
      try {
        const receipt = await turn.interrupt();
        if (receipt.outcome === 'acked' || receipt.outcome === 'closed') {
          stopped.add(turn.sessionId);
        }
      } catch (err) {
        logger.warn('[pause] could not interrupt a turn', {
          sessionId: turn.sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })
  );
  return stopped;
}
