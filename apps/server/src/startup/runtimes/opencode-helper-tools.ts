import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { recordRuntimeToolCall } from '../../services/runtimes/shared/tools/record-tool-use.js';
import type { OpenCodeRuntimeOptions } from '../../services/runtimes/opencode/runtime-options.js';

/** Record native helper results through the parent chat's usual audit trail. */
export const openCodeHelperTools: NonNullable<OpenCodeRuntimeOptions['helperTools']> = (
  sessionId,
  turn
) => {
  let actor: ReturnType<ReturnType<typeof spaceTurns>['toolCalls']['actorOf']>;
  return ({ helperId, toolCallId, name, input, failed }) => {
    try {
      actor ??= spaceTurns().toolCalls.actorOf('opencode', turn);
      if (!actor) return;
      recordRuntimeToolCall(
        {
          runtime: 'opencode',
          sessionId,
          helperId,
          toolCallId,
          name,
          input: JSON.stringify(input),
          actor,
        },
        failed ? 'failed' : 'ok'
      );
    } catch {
      // An unavailable audit trail must not interrupt the turn.
    }
  };
};
