/**
 * The prompt text blocks a turn on another computer reads (spec
 * `space-computer-contract` §5.2; the lead's ruling on W15), built on the
 * home by the very agent facts port a turn on this Mac reads. Each block is
 * the port's own answer for this turn, taken as it comes: the memory
 * snapshot and its notes line, the task frame, the rendered document events
 * and the unmarked-turn clause. The computer's runtimes render them with the
 * same code they run on a Mac, from these answers (W20 serves its port from
 * them). Nothing here renders a block a second way.
 *
 * **The agent's memory goes only to the computer the agent is placed on.**
 * The placement is the home's own record, read here, when the start is sent;
 * nothing the computer reports is an input. For any other computer the memory
 * is never read, and the start carries none.
 *
 * @module services/core/hub-relay/remote-face/prompt-blocks
 */
import type { AgentFactsPort, AgentHome } from '@dorkos/shared/agent-facts';
import type { MemorySnapshot } from '@dorkos/shared/memory-provider';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { Task, TaskRun } from '@dorkos/shared/types';
import type { TurnPromptBlocks } from '@dorkos/shared/wire/turns';

/** The port's text blocks, as a Mac's turn reads them. */
export type PromptBlockFacts = Pick<
  AgentFactsPort,
  'memorySnapshot' | 'memoryNotesLine' | 'taskAppend' | 'renderDocEvents' | 'unmarkedTurnClause'
>;

/** What one turn's blocks are built for. */
export interface PromptBlocksFor {
  /** The start the blocks ride with. */
  readonly request: Pick<TurnStartRequest, 'agentId' | 'docEvents'>;
  /** The computer the start goes to. */
  readonly computerId: string;
  /** The home's record of where an agent is placed, read when the start is sent; `null` for none. */
  readonly placement: (agentId: string) => string | null;
  /** The agent's home on this home, which its memory is read under. */
  readonly agentHome?: AgentHome;
  /** The task and its run, for a task's turn. */
  readonly task?: { readonly task: Task; readonly run: TaskRun };
}

/** A snapshot the provider could not give: the computer renders it as a Mac does, with notes only. */
const UNREADABLE: MemorySnapshot = {
  status: 'error',
  content: '',
  bytes: 0,
  truncated: false,
  error: 'The memory could not be read on the home.',
};

/**
 * Build one turn's prompt blocks from the port.
 *
 * @param facts - The home's agent facts port, the one a Mac's turn reads.
 * @param turn - The start, where it goes and what it is for.
 */
export async function buildPromptBlocks(
  facts: PromptBlockFacts,
  turn: PromptBlocksFor
): Promise<TurnPromptBlocks> {
  const blocks: TurnPromptBlocks = { unmarkedTurnClause: facts.unmarkedTurnClause() };
  const agentId = turn.request.agentId;
  const placedHere = agentId !== undefined && turn.placement(agentId) === turn.computerId;
  if (placedHere && turn.agentHome !== undefined) {
    const home = turn.agentHome;
    // As a Mac's turn reads them: a notes line that cannot be listed is none,
    // and a snapshot that throws is unreadable (`agent-context.ts`).
    const notesLine = await facts.memoryNotesLine(agentId, home).catch(() => '');
    const snapshot = await facts.memorySnapshot(agentId, home).catch(() => UNREADABLE);
    blocks.memory = { snapshot, notesLine };
  }
  if (turn.task) blocks.taskAppend = facts.taskAppend(turn.task.task, turn.task.run);
  if (turn.request.docEvents) blocks.docEvents = facts.renderDocEvents(turn.request.docEvents);
  return blocks;
}
