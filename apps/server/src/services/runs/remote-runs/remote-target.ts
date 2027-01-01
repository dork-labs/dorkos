/**
 * Which computer a run goes to (spec `space-computer-contract` §6.1, §6.4,
 * §9; step W15): the chat's binding when it has one, else its agent's
 * placement, else this Mac. Every hand-over path asks this one rule, so no
 * path sends a run elsewhere than the others would.
 *
 * - **A chat bound to another computer** goes there, and only while its agent
 *   is still placed on that computer. After a move it waits
 *   `bound_elsewhere`: a chat never follows its agent (§9). Once the move is
 *   over, a run nobody typed ends there (`left-behind.ts`).
 * - **A chat that already runs on this Mac** stays here; when its agent is now
 *   placed on another computer, it waits `bound_elsewhere` the same way.
 * - **A new chat** goes where its agent is placed, or here when it has none.
 * - **While the agent is being moved** (W18), every run that would go to its
 *   computer waits `moving`, whichever half of the move is under way.
 *
 * Placement is the home's own record, read now; nothing a computer reports is
 * an input.
 *
 * @module services/runs/remote-runs/remote-target
 */
import type { WaitReason } from '@dorkos/shared/turn-port';
import type { ChatComputerBindingRow } from '@dorkos/db';

/** A computer, by its channel id and its record id (`dork:host:` and a ULID). */
interface RemoteComputer {
  readonly computerId: string;
  readonly hostId: string;
}

/** Where an agent is placed, and whether it is being moved now (W18). */
interface RemotePlacement extends RemoteComputer {
  readonly moving: boolean;
}

/** What the rule reads. */
export interface RemoteTargetSources {
  /** The chat's binding to another computer, if any. */
  bindingOf(sessionId: string): ChatComputerBindingRow | undefined;
  /** Whether the chat already runs on this Mac (its runtime is bound here). */
  boundHere(sessionId: string): boolean;
  /** The computer the agent is placed on, from the home's record, or `null` for none. */
  placementOf(agentId: string): RemotePlacement | null;
  /** A computer record's live channel id, or `null` when none is known. */
  computerOfHost(hostId: string): string | null;
  /** The agent a chat runs as, for a run that names none (a protected source's), or `undefined`. */
  agentOfChat(sessionId: string): string | undefined;
}

/** Where a run goes. */
export type RemoteTarget =
  | { readonly kind: 'here' }
  | {
      readonly kind: 'wait';
      readonly wait: WaitReason;
      /** With `bound_elsewhere`: the chat stays there for good, for no move of its agent is under way. */
      readonly stays?: 'home' | 'computer';
    }
  | {
      readonly kind: 'there';
      readonly placement: RemoteComputer;
      readonly binding: ChatComputerBindingRow | undefined;
    };

/**
 * The computer a chat's run goes to.
 *
 * @param sources - The bindings, the placements and the computers.
 * @param sessionId - The chat.
 * @param agentId - The agent the run runs as, if any.
 */
export function remoteTargetOf(
  sources: RemoteTargetSources,
  sessionId: string,
  agentId: string | undefined
): RemoteTarget {
  const agent = agentId ?? sources.agentOfChat(sessionId);
  const placement = agent === undefined ? null : sources.placementOf(agent);
  const binding = sources.bindingOf(sessionId);
  if (binding) {
    if (agent !== undefined && placement?.hostId !== binding.hostId) {
      return boundElsewhere(placement, 'computer');
    }
    if (placement?.moving) return { kind: 'wait', wait: 'moving' };
    const computerId = sources.computerOfHost(binding.hostId);
    if (computerId === null) return { kind: 'wait', wait: 'computer_away' };
    return { kind: 'there', placement: { computerId, hostId: binding.hostId }, binding };
  }
  if (!placement) return { kind: 'here' };
  if (sources.boundHere(sessionId)) return boundElsewhere(placement, 'home');
  if (placement.moving) return { kind: 'wait', wait: 'moving' };
  return { kind: 'there', placement, binding: undefined };
}

/** A chat that stays on `side`; for good only when its agent is not being moved now. */
function boundElsewhere(
  placement: RemotePlacement | null,
  side: 'home' | 'computer'
): RemoteTarget {
  return {
    kind: 'wait',
    wait: 'bound_elsewhere',
    ...(placement?.moving ? {} : { stays: side }),
  };
}

/**
 * Where a chat stays for good because its agent left it, or `null`: it can
 * take a turn, it waits for something that ends, or a move is under way.
 *
 * @param sources - The bindings, the placements and the computers.
 * @param sessionId - The chat.
 * @param agentId - The agent the run runs as, if any.
 */
export function staysForGood(
  sources: RemoteTargetSources,
  sessionId: string,
  agentId: string | undefined
): 'home' | 'computer' | null {
  const target = remoteTargetOf(sources, sessionId, agentId);
  return target.kind === 'wait' ? (target.stays ?? null) : null;
}
