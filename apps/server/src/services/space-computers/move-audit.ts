/**
 * The audit rows of an agent's moves (spec `space-computer-contract` §9, step
 * W18): one for each step and each refused ask, naming the agent, both
 * computers and the person who asked. A wait the old computer ended early names
 * that computer and its boot. Startup writes them; who acted is its to say.
 *
 * @module services/space-computers/move-audit
 */
import type { AuditChange, AuditOutcome, AuditTarget } from '@dorkos/shared/audit-schemas';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { MoveAsk, MoveEvent, MoveRefusal } from './agent-moves.js';
import type { AgentMove } from './move-store.js';

/** One row, without who acted. */
interface MoveRow {
  readonly action: string;
  readonly operation: 'modify';
  readonly outcome: AuditOutcome;
  readonly summary: string;
  readonly target: AuditTarget;
  readonly change: AuditChange[];
  readonly reason?: string;
}

/** The name a computer's record has, or `undefined`. */
type NameOf = (hostId: string) => string | undefined;

/** Both computers, as the row's change shows them. */
function between(from: string | null, to: string, nameOf: NameOf): AuditChange[] {
  const named = (hostId: string | null) =>
    hostId === null ? null : { host: hostRefOf(hostId), name: nameOf(hostId) ?? null };
  return [{ field: 'computer', before: named(from), after: named(to) }];
}

const SUMMARIES: Record<MoveEvent['kind'], string> = {
  asked: 'A person asked to move an agent to another computer',
  placed: 'An agent was placed on another computer',
  done: 'An agent’s move ended',
};

/** What a step's row says beside the computers. */
function reasonOf(move: AgentMove, event: MoveEvent): string {
  const by = `Asked by ${move.askedBy}`;
  if (event.kind === 'placed') {
    return event.releasedBy === null
      ? `${by}; no computer could still run it`
      : `${by}; ${hostRefOf(move.fromHostId)}, boot ${event.releasedBy}, gave the agent up`;
  }
  return event.kind === 'done' && event.superseded ? `${by}; a new move took its place` : by;
}

/**
 * One step's row.
 *
 * @param move - The move.
 * @param event - The step.
 * @param nameOf - Each computer's name.
 */
export function moveRow(move: AgentMove, event: MoveEvent, nameOf: NameOf): MoveRow {
  return {
    action: `agents.place.${event.kind}`,
    operation: 'modify',
    outcome: 'ok',
    summary: SUMMARIES[event.kind],
    target: { type: 'agent', id: move.agentId },
    change: between(move.fromHostId, move.toHostId, nameOf),
    reason: reasonOf(move, event),
  };
}

/**
 * A refused ask's row.
 *
 * @param ask - What was asked.
 * @param from - Where the agent runs, when known.
 * @param why - Why it was refused.
 * @param nameOf - Each computer's name.
 */
export function refusedMoveRow(
  ask: MoveAsk,
  from: string | null,
  why: MoveRefusal,
  nameOf: NameOf
): MoveRow {
  return {
    action: 'agents.place.refused',
    operation: 'modify',
    outcome: 'refused',
    summary: 'A move of an agent to another computer was refused',
    target: { type: 'agent', id: ask.agentId },
    change: between(from, ask.hostId, nameOf),
    reason: why,
  };
}
