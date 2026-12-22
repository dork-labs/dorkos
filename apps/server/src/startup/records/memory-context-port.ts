/**
 * The sink every turn's start goes to (spec `fewer-asks` W4): find the agent whose home the turn
 * stands in, count its memory context, and write the `turn.memory_context` row. A composition root,
 * so the mark record imports neither `memory/` nor `record/`.
 *
 * @module startup/records/memory-context-port
 */
import { logger } from '../../lib/logger.js';
import {
  homeOf,
  resolveAgentHome,
  turnAgentOf,
} from '../../services/core/agent-identity/agent-home.js';
import type { TurnStarted } from '../../services/core/turn-power/mark-record/mark-record.js';
import {
  UNKNOWN_MEMORY_CONTEXT,
  countMemoryContext,
} from '../../services/memory/memory-context-counts.js';
import { writeMemoryContextRow } from '../../services/record/audit/memory-context-rows.js';

/**
 * Count one turn's memory context and write its row. A turn outside any agent's home has no
 * memory to count, so both counts are `null`. Never rejects.
 *
 * @param turn - The turn that started.
 */
export async function writeTurnMemoryContext(turn: TurnStarted): Promise<void> {
  try {
    // Resolved once, so the row names the agent whose memory it counted.
    const home = homeOf(resolveAgentHome(turn.place.cwd, turnAgentOf(turn.place))) ?? null;
    // The home stands in for the id, as `memory_write` does: memory is the agent's by its home.
    const counts = home
      ? await countMemoryContext({ agentId: home, agentPath: home })
      : UNKNOWN_MEMORY_CONTEXT;
    writeMemoryContextRow(turn, counts, home);
  } catch (err) {
    // The record never costs the turn.
    logger.debug('[memory-context] could not record a turn start', { err: String(err) });
  }
}
