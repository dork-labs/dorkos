/**
 * What work of an agent this home still counts (spec `space-computer-contract`
 * §9; step W18), read when a person asks to move the agent: a move is refused
 * while there is any, and nothing here stops it.
 *
 * - {@link AgentWork.running}: a live run, on any computer. Every move waits
 *   for it, so no turn is ever cut off by a move.
 * - {@link AgentWork.worksHere}: what only this Mac holds, for a move off it:
 *   words in this Mac's line, a launch under way, background work. Runs that
 *   wait without any of these go wherever their agent runs when their turn
 *   comes, so they hold nothing up.
 *
 * A run that names no agent is its chat's agent's, as for a start.
 *
 * @module services/runs/remote-runs/agent-work
 */
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { TurnRun } from '../run-types.js';

/** What the reads ask. */
interface AgentWorkSources {
  readonly db: Db;
  /** Every live run, on any computer. */
  liveRuns(): readonly Pick<TurnRun, 'sessionId' | 'agentId'>[];
  /** The agent a chat runs as. */
  agentOfChat(sessionId: string): string | undefined;
  /** Whether a row of this Mac's own line still holds a run's words. */
  rowExists(queueMessageId: string): boolean;
  /** Whether this Mac holds a run: waiting in its line, launching or running. */
  holds(runId: string): boolean;
  /** The chats here with background work running. */
  backgroundChats(): readonly string[];
}

/** The work of an agent, as a move asks after it. */
export class AgentWork {
  /**
   * Read the work from its sources.
   *
   * @param sources - See `AgentWorkSources`.
   */
  constructor(private readonly sources: AgentWorkSources) {}

  /**
   * Whether a run of the agent is live, on any computer.
   *
   * @param agentId - The agent.
   */
  running(agentId: string): boolean {
    return this.sources.liveRuns().some((run) => this.isOf(agentId, run));
  }

  /**
   * Whether this Mac holds work of the agent that has no live run.
   *
   * @param agentId - The agent.
   */
  worksHere(agentId: string): boolean {
    const { db, agentOfChat, rowExists, holds, backgroundChats } = this.sources;
    if (backgroundChats().some((sessionId) => agentOfChat(sessionId) === agentId)) return true;
    const waiting = db
      .select({
        id: turnRuns.id,
        sessionId: turnRuns.sessionId,
        agentId: turnRuns.agentId,
        rowId: turnRuns.queueMessageId,
      })
      .from(turnRuns)
      .where(eq(turnRuns.status, 'queued'))
      .all();
    return waiting.some(
      (run) =>
        (holds(run.id) || (run.rowId !== null && rowExists(run.rowId))) && this.isOf(agentId, run)
    );
  }

  private isOf(agentId: string, run: Pick<TurnRun, 'sessionId' | 'agentId'>): boolean {
    return (run.agentId ?? this.sources.agentOfChat(run.sessionId)) === agentId;
  }
}
