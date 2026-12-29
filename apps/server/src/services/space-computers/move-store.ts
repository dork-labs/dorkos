/**
 * An agent's moves between computers, as stored (spec `space-computer-contract`
 * §9, step W18): the one writer of `space_computer_agent_moves`.
 *
 * Every step is a compare-and-set on the phase it leaves, so a move that is
 * picked up twice (a tick and a status at once, or a home that restarted in
 * the middle) takes each step once. What each phase means, and who takes the
 * steps, is `agent-moves.ts`.
 *
 * @module services/space-computers/move-store
 */
import { monotonicFactory } from 'ulidx';
import { and, asc, count, eq, ne, spaceComputerAgentMoves, type Db } from '@dorkos/db';

/** One move, as stored. */
export type AgentMove = Readonly<typeof spaceComputerAgentMoves.$inferSelect>;

/** Ids that sort in the order they were made, even within one millisecond. */
const ulid = monotonicFactory();

/** The moves, over one database. */
export class MoveStore {
  /**
   * Read and write the moves over one database.
   *
   * @param db - The server's database.
   * @param now - The wall clock, for the times a person reads; nothing compares them.
   */
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date()
  ) {}

  /**
   * An agent's open move, if it is being moved now.
   *
   * @param agentId - The agent.
   */
  open(agentId: string): AgentMove | undefined {
    return this.db
      .select()
      .from(spaceComputerAgentMoves)
      .where(
        and(eq(spaceComputerAgentMoves.agentId, agentId), ne(spaceComputerAgentMoves.phase, 'done'))
      )
      .get();
  }

  /** Every open move, the oldest first. */
  allOpen(): AgentMove[] {
    return this.db
      .select()
      .from(spaceComputerAgentMoves)
      .where(ne(spaceComputerAgentMoves.phase, 'done'))
      .orderBy(asc(spaceComputerAgentMoves.id))
      .all();
  }

  /**
   * How many agents are on their way to a computer and not placed there yet.
   *
   * @param hostId - The computer's record id.
   */
  drainingInto(hostId: string): number {
    const row = this.db
      .select({ n: count() })
      .from(spaceComputerAgentMoves)
      .where(
        and(
          eq(spaceComputerAgentMoves.toHostId, hostId),
          eq(spaceComputerAgentMoves.phase, 'draining')
        )
      )
      .get();
    return row?.n ?? 0;
  }

  /**
   * Record a move a person asked for, `draining`. The table refuses a second
   * open move of one agent.
   *
   * @param move - The agent, both computers' record ids and the person's account id.
   */
  begin(move: Pick<AgentMove, 'agentId' | 'fromHostId' | 'toHostId' | 'askedBy'>): AgentMove {
    const row = {
      ...move,
      id: ulid(),
      phase: 'draining' as const,
      askedAt: this.now().toISOString(),
      placedAt: null,
      doneAt: null,
    };
    this.db.insert(spaceComputerAgentMoves).values(row).run();
    return row;
  }

  /**
   * `draining` → `placed`, once.
   *
   * @param id - The move.
   * @returns Whether this call took the step.
   */
  placed(id: string): boolean {
    return this.step(id, 'draining', { phase: 'placed', placedAt: this.now().toISOString() });
  }

  /**
   * `placed` → `done`, once.
   *
   * @param id - The move.
   * @returns Whether this call took the step.
   */
  done(id: string): boolean {
    return this.step(id, 'placed', { phase: 'done', doneAt: this.now().toISOString() });
  }

  private step(
    id: string,
    from: AgentMove['phase'],
    set: Partial<typeof spaceComputerAgentMoves.$inferInsert>
  ): boolean {
    const result = this.db
      .update(spaceComputerAgentMoves)
      .set(set)
      .where(and(eq(spaceComputerAgentMoves.id, id), eq(spaceComputerAgentMoves.phase, from)))
      .run();
    return result.changes === 1;
  }
}
