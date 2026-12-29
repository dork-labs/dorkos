/**
 * What this computer says when the pause holds a turn back (spec
 * `computer-side-starts-alone` §5.6, C17): the refusal it throws, and a
 * `turn_held` record it hands the space side.
 *
 * The record carries what happened and where, never who: no agent, no name,
 * no actor (Security Must 2). The space side stamps the agent from its own run
 * record and writes the audit row; one it cannot stamp is written with the agent unknown.
 *
 * @module services/session/turn-port/pause/turn-held
 */
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import type { PausedAgentRef } from '@dorkos/shared/verify-chat-agent';
import { logger } from '../../../../lib/logger.js';

/** What started a turn the pause held back. */
type HeldVia = 'message' | 'schedule' | 'room' | 'turn';

/** One trigger the pause held back on this computer. No attribution: the space adds it. */
export interface TurnHeldRecord {
  /** What started it. */
  readonly via: HeldVia;
  /** The chat it was for. */
  readonly sessionId: string;
  /** The run it was for, when this computer holds one. */
  readonly runId?: string;
  /** The runtime it would have run on. */
  readonly runtime?: string;
}

/** Thrown in place of a turn when the agent it is for is paused. */
export class AgentPausedError extends Error {
  /** The machine-readable code every surface keys on. */
  readonly code = AGENT_PAUSED_CODE;

  /**
   * Refuse on behalf of a paused agent.
   *
   * @param agent - The paused agent, named for the refusal's words only.
   */
  constructor(readonly agent: PausedAgentRef) {
    super(`${agent.name} is paused. Resume it before it can work again.`);
    this.name = 'AgentPausedError';
    this.pausedAt = agent.pausedAt;
  }

  /** When the pause began, so a surface can say so once per pause. */
  readonly pausedAt: string | undefined;
}

let sink: ((record: TurnHeldRecord) => void) | undefined;

/**
 * Hand this computer the space side's receiver for its `turn_held` records, or clear it.
 *
 * @param next - The receiver, or `undefined`.
 */
export function setTurnHeldSink(next: ((record: TurnHeldRecord) => void) | undefined): void {
  sink = next;
}

/** Whether a turn a pause held back has somewhere to be recorded. */
export function turnHeldSinkReady(): boolean {
  return sink !== undefined;
}

/**
 * Tell the space side the pause held a trigger back. Never throws: a record
 * that cannot be handed over must not let the turn through.
 *
 * @param record - What was held, and where.
 */
export function reportTurnHeld(record: TurnHeldRecord): void {
  try {
    sink?.(record);
  } catch (err) {
    logger.warn('[pause] could not hand over a held turn', {
      sessionId: record.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The error a turn refused because its agent is paused rides the stream as:
 * its own code, the agent's id in `reason` (the app offers Resume for it), and
 * no category or stack, because nothing broke (spec `audit-trail` PR5). Read
 * by its code, so this module need not load the pause service. `undefined`
 * for every other failure.
 */
export function pausedErrorEvent(err: unknown): StreamEvent | undefined {
  if (!(err instanceof Error) || (err as Error & { code?: unknown }).code !== AGENT_PAUSED_CODE) {
    return undefined;
  }
  const agentId = (err as Error & { agent?: { id?: unknown } }).agent?.id;
  return {
    type: 'error',
    data: {
      message: err.message,
      code: AGENT_PAUSED_CODE,
      ...(typeof agentId === 'string' ? { reason: agentId } : {}),
    },
  };
}
