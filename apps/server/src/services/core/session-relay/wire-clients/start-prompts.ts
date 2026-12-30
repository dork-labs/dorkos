/**
 * The prompt text each `turn.start` brought from the home (spec
 * `space-computer-contract` §5.2, step W20 S4a): this computer's runtimes ask
 * their agent facts port for it exactly as they do on a Mac, and get what the
 * home built for the turn. Nothing here renders a word.
 *
 * - An agent's memory is the one its newest start carried. A start that carried
 *   none (its memory is off) leaves none.
 * - The switches and the unmarked-turn clause are the home's own, the same for
 *   every turn, so the newest start's are the ones read.
 * - Document events are read back by the events they were rendered from.
 *
 * Kept in memory only, like the turns: after a restart nothing runs until a
 * new start brings its own.
 *
 * @module services/core/session-relay/wire-clients/start-prompts
 */
import { AGENT_FACTS_UNWIRED, type TurnPromptFacts } from '@dorkos/shared/agent-facts';
import type { CanvasChannelDocEventsContext } from '@dorkos/shared/canvas-channel-schemas';
import type { MemorySnapshot } from '@dorkos/shared/memory-provider';
import { AGENT_COMPUTER_MAX_TURNS } from '@dorkos/shared/wire/limits';
import type { TurnPromptBlocks, TurnStartRun } from '@dorkos/shared/wire/turns';

/** An agent with no memory to show. */
const NO_MEMORY: MemorySnapshot = { status: 'absent', content: '', bytes: 0, truncated: false };

/** The prompt text of this boot's starts. */
export class StartPrompts {
  private newest: Pick<TurnStartRun, 'promptFacts' | 'blocks'> | undefined;
  private readonly memories = new Map<string, TurnPromptBlocks['memory']>();
  /** The rendered text of each start's document events, by the events themselves. */
  private readonly docEvents = new Map<string, string>();

  /**
   * Keep a start's prompt text, before its turn is handed over.
   *
   * @param start - The start, as the home sent it.
   */
  took(start: TurnStartRun): void {
    const { run, blocks } = start;
    this.newest = start;
    if (run.agentId !== undefined) this.memories.set(run.agentId, blocks.memory);
    if (!run.docEvents || blocks.docEvents === undefined) return;
    const events = JSON.stringify(run.docEvents);
    // Put back last, so the same events sent again count as this start's.
    this.docEvents.delete(events);
    this.docEvents.set(events, blocks.docEvents);
    // More than this many turns never run at once, so the oldest was read long ago.
    if (this.docEvents.size > AGENT_COMPUTER_MAX_TURNS)
      this.docEvents.delete(this.docEvents.keys().next().value!);
  }

  /** The home's switches, all off before any start. */
  promptFacts(): TurnPromptFacts {
    return (
      this.newest?.promptFacts ?? { tasksEnabled: false, relayEnabled: false, memoryBenched: false }
    );
  }

  /**
   * An agent's memory, as its newest start carried it.
   *
   * @param agentId - The agent.
   */
  async memorySnapshot(agentId: string): Promise<MemorySnapshot> {
    // No start of its own yet is "cannot tell", never "it has none".
    if (!this.memories.has(agentId)) throw new Error(AGENT_FACTS_UNWIRED);
    return this.memories.get(agentId)?.snapshot ?? NO_MEMORY;
  }

  /**
   * The line pointing at an agent's notes files, or `''`.
   *
   * @param agentId - The agent.
   */
  async memoryNotesLine(agentId: string): Promise<string> {
    return this.memories.get(agentId)?.notesLine ?? '';
  }

  /**
   * A turn's document events, as the home rendered and fenced them.
   *
   * @param context - The events.
   */
  renderDocEvents(context: CanvasChannelDocEventsContext): string {
    const text = this.docEvents.get(JSON.stringify(context));
    if (text === undefined) throw new Error('These document events came with no start');
    return text;
  }

  /** The home's clause naming what carries no outsider mark. */
  unmarkedTurnClause(): string {
    if (!this.newest) throw new Error(AGENT_FACTS_UNWIRED);
    return this.newest.blocks.unmarkedTurnClause;
  }
}
