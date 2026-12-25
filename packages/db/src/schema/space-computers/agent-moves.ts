/**
 * An agent's moves between computers (spec `space-computer-contract` §9, step
 * W18): one row per move a person asked for, kept as the history of where the
 * agent ran.
 *
 * Space data, like the placement it changes, with the same one writer
 * (`services/space-computers/`). A move is a small state machine, so a home
 * that restarts in the middle of one goes on from the phase it wrote:
 *
 * - `draining`: the old computer is told to stop, and the home waits until its
 *   view of that computer's runner lease has ended. Nothing starts anywhere.
 * - `placed`: the placement names the new computer, which has not said yet
 *   that it holds the lease.
 * - `done`: the new computer named the lease, so the agent's runs go there.
 *
 * @module db/schema/space-computers/agent-moves
 */
import { sql } from 'drizzle-orm';
import { check, index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { spaceComputers } from './space-computers.js';

/** A move's phases, in order. See this module's doc. */
export const SPACE_COMPUTER_MOVE_PHASES = ['draining', 'placed', 'done'] as const;

/** One of {@link SPACE_COMPUTER_MOVE_PHASES}. */
export type SpaceComputerMovePhase = (typeof SPACE_COMPUTER_MOVE_PHASES)[number];

const phaseList = sql.raw(SPACE_COMPUTER_MOVE_PHASES.map((phase) => `'${phase}'`).join(', '));

/** Crockford base32, upper case, 26 characters: a ULID, as SQLite's GLOB spells it. */
const ULID_GLOB = sql.raw(`'${'[0-9A-HJKMNP-TV-Z]'.repeat(26)}'`);

/**
 * One move. The home's own record stands for "this computer" on either side,
 * so a first placement is a move from it and a move home is one to it.
 */
export const spaceComputerAgentMoves = sqliteTable(
  'space_computer_agent_moves',
  {
    /** A ULID the home minted, so moves sort in the order they were asked. */
    id: text('id').primaryKey(),
    /** The agent that moves (a Mesh ULID). */
    agentId: text('agent_id').notNull(),
    /** The computer it leaves. */
    fromHostId: text('from_host_id')
      .notNull()
      .references(() => spaceComputers.id, { onDelete: 'restrict' }),
    /** The computer it goes to. */
    toHostId: text('to_host_id')
      .notNull()
      .references(() => spaceComputers.id, { onDelete: 'restrict' }),
    /** See {@link SPACE_COMPUTER_MOVE_PHASES}. */
    phase: text('phase', { enum: SPACE_COMPUTER_MOVE_PHASES }).notNull(),
    /** The account id of the person who asked. */
    askedBy: text('asked_by').notNull(),
    /** When they asked. ISO 8601 UTC. */
    askedAt: text('asked_at').notNull(),
    /** When the placement changed; null while it drains. */
    placedAt: text('placed_at'),
    /** When the new computer named the lease; null before. */
    doneAt: text('done_at'),
  },
  (t) => [
    // One open move per agent.
    uniqueIndex('space_computer_agent_moves_one_open')
      .on(t.agentId)
      .where(sql`"phase" <> 'done'`),
    index('space_computer_agent_moves_agent').on(t.agentId, t.id),
    check('space_computer_agent_moves_id', sql`${t.id} GLOB ${ULID_GLOB}`),
    check('space_computer_agent_moves_phase', sql`${t.phase} IN (${phaseList})`),
    check('space_computer_agent_moves_hosts', sql`${t.fromHostId} <> ${t.toHostId}`),
    check(
      'space_computer_agent_moves_placed',
      sql`(${t.phase} = 'draining') = (${t.placedAt} IS NULL)`
    ),
    check(
      'space_computer_agent_moves_done',
      sql`(${t.phase} = 'done') = (${t.doneAt} IS NOT NULL)`
    ),
  ]
);
