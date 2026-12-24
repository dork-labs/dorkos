/** Live facts from settings actually handed to this Claude turn's query. */
import type { RuntimeToolTurnFacts } from '../../../core/connections-lease/index.js';
import type { CapabilityHoldSession } from '../../../core/capabilities/capability-approval-hold.js';
import type { AgentSession } from '../agent-types.js';
import { neverAsks, runningPermissionMode } from '../turn-permission.js';
import { chosenModeWithinOwnBounds } from '../../../core/turn-power/full-autonomy.js';
import { chosenModeOfTurn } from '../../shared/policy/turn-chosen-mode.js';
import { CLAUDE_CODE_CAPABILITIES } from '../runtime-constants.js';

/** Actual launch/control metadata, owned by one existing connector turn. */
export interface ClaudeToolLaunchSettings {
  readonly permissionMode: string | undefined;
  readonly turnLevelMode?: string;
  readonly sdkPermissionMode: string | undefined;
  readonly model?: string;
  readonly autoModeConfirmedFor?: string;
}

/** Forward writes into the existing queue only while its exact owner remains live. */
function claudeHoldSessionView(
  session: CapabilityHoldSession,
  ownsCurrentTurn: () => boolean
): CapabilityHoldSession {
  const actualQueue = session.eventQueue;
  const current = () => ownsCurrentTurn() && session.eventQueue === actualQueue;
  const eventQueue = new Proxy(actualQueue, {
    set(target, key, value) {
      return current() ? Reflect.set(target, key, value, target) : true;
    },
  });
  return {
    eventQueue,
    get eventQueueNotify() {
      const notify = session.eventQueueNotify;
      return current() && notify
        ? () => {
            if (current() && session.eventQueueNotify === notify) notify();
          }
        : undefined;
    },
  };
}

/**
 * Read current bounds through existing policy helpers, never queued session choices.
 *
 * @param session - The live session.
 * @param applied - The settings handed to this turn's query.
 * @param signal - Aborts once the turn's tools retire.
 * @param ownsCurrentTurn - Whether this turn still owns the session's query.
 * @param sessionId - The id the turn was sent under, when known: its rules object is held there.
 */
export function readClaudeToolTurn(
  session: AgentSession,
  applied: ClaudeToolLaunchSettings,
  signal: AbortSignal,
  ownsCurrentTurn: () => boolean,
  sessionId?: string
): RuntimeToolTurnFacts | undefined {
  if (!ownsCurrentTurn() || signal.aborted || applied.sdkPermissionMode === undefined)
    return undefined;
  const bounds = {
    turnPermissionCeiling: session.turnPermissionCeiling,
    backgroundPermissionCeiling: session.backgroundPermissionCeiling,
  };
  const choice = { ...applied, ...bounds };
  const effectiveMode = runningPermissionMode({
    ...choice,
    permissionMode: applied.sdkPermissionMode,
    turnLevelMode: undefined,
  });
  const modes = CLAUDE_CODE_CAPABILITIES.permissionModes;
  // The turn's own bound from its rules object when one matches, else the old reader (C16); then
  // the bound background work carries, which the object does not hold.
  const chosenMode = chosenModeWithinOwnBounds(
    modes,
    chosenModeOfTurn(modes, applied.turnLevelMode ?? applied.permissionMode, {
      sessionId,
      runId: session.turnRunId,
      ceiling: session.turnPermissionCeiling,
      fallback: chosenModeWithinOwnBounds,
    }),
    session.backgroundPermissionCeiling
  );
  return {
    effectiveMode,
    chosenMode,
    neverAsks: neverAsks(choice),
    // Nobody to answer: the values Claude Code's own hold reads (C10-5b).
    unattended: session.unattendedApprovals === true || session.unattendedTurn === true,
    session: claudeHoldSessionView(session, ownsCurrentTurn),
    signal,
  };
}
