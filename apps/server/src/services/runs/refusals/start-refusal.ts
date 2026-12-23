/**
 * A start the space face refuses before anything is saved (spec
 * `turns-survive-restarts` §3.1), and the two refusals for a start bound for
 * another computer (`space-computer-contract` §5.2, §16 Linear; step W15):
 *
 * - **`too_large`** (O19): the start passes the byte budget one `turn.start`
 *   frame carries, measured on the start's own fields; the reason names the
 *   part and its cap. The prompt blocks, built when the start is sent, are
 *   checked again then, and a block over its cap cancels the run then.
 * - **`browser_remote`**: the start continues the agent's browser (a person
 *   handed it back), which cannot reach an agent on another computer until
 *   the browser tables' tie to the space is cut (DOR-5281).
 *
 * Its own file so `turn-port.ts` stays under its line limit; `turn-port.ts`
 * re-exports {@link TurnStartRefusedError}.
 *
 * @module services/runs/refusals/start-refusal
 */
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { turnStartBudgetBreach, turnStartBudgetReason } from '@dorkos/shared/wire/turns';
import { remoteTargetOf, type RemoteTargetSources } from '../remote-runs/remote-target.js';

/** Why the space face refused a start before saving anything. */
type SpaceRefusalReason =
  | 'content_too_long'
  | 'invalid_input'
  | 'invalid_agent_path'
  | 'agent_paused'
  | 'too_large'
  | 'browser_remote';

/** A start refused at `start()`: nothing was saved. */
export class TurnStartRefusedError extends Error {
  /**
   * Refuse a start.
   *
   * @param reason - Which check refused it.
   * @param message - The plain sentence a caller shows.
   */
  constructor(
    readonly reason: SpaceRefusalReason,
    message: string
  ) {
    super(message);
    this.name = 'TurnStartRefusedError';
  }
}

/** The start key a browser hand-back's wake is saved under (`wakeStartKey('hand-back', …)`). */
const BROWSER_HAND_BACK_KEY = 'wake:hand-back:';

/** The switches a start's prompt reads are three booleans; sized as their largest. */
const PROMPT_SWITCHES = { tasksEnabled: false, relayEnabled: false, memoryBenched: false };

/**
 * The refusal a start bound for another computer meets, or `undefined` when
 * it runs here or fits.
 *
 * @param remote - Where runs go, when another computer can take them.
 * @param start - The parsed start.
 */
export function remoteStartRefusal(
  remote: RemoteTargetSources | undefined,
  start: StartTurnInput
): TurnStartRefusedError | undefined {
  if (!remote || remoteTargetOf(remote, start.sessionId, start.agentId).kind === 'here') {
    return undefined;
  }
  if (start.startKey?.startsWith(BROWSER_HAND_BACK_KEY)) {
    return new TurnStartRefusedError(
      'browser_remote',
      'This agent works on another computer, so it cannot use its browser yet.'
    );
  }
  const breach = turnStartBudgetBreach(start, PROMPT_SWITCHES);
  return breach
    ? new TurnStartRefusedError(
        'too_large',
        `This is too large to send to the agent's computer. ${turnStartBudgetReason(breach)}`
      )
    : undefined;
}
