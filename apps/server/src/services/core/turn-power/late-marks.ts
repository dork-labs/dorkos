/**
 * Starts a chat's next turn with a mark that landed after its last turn let go of its rules object
 * (Security's ruling A on C23b part 3). `running-turn-marks.ts` keeps what landed.
 *
 * @module services/core/turn-power/late-marks
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionBound,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { withHeldChatMark } from './held-chat-mark.js';
import { lateMarksOf } from './running-turn-marks.js';
import { ceilingCarrying, hasMarks } from './turn-marks.js';

/**
 * The options a turn is started with once a mark landed on its chat after the last turn let go of
 * its rules object: this turn carries it, whoever sent it, so the late mark is never lost.
 * A new options object, so it is not the owner's clean turn either.
 *
 * @param sessionId - The chat.
 * @param opts - The options the turn was sent with.
 */
function withLateMarks(sessionId: string, opts: MessageOpts | undefined): MessageOpts | undefined {
  const late = lateMarksOf(primaryOf(sessionId))?.marks;
  if (late === undefined || !hasMarks(late)) return opts;
  const teammate = ceilingCarrying(late);
  return {
    ...opts,
    ...(late.outsider === true
      ? { carriedMarks: { ...opts?.carriedMarks, outsider: true as const } }
      : {}),
    // A record that lowers nothing, joined to whatever bound the turn was sent with.
    ...(teammate !== undefined
      ? { permissionCeiling: bothBounds(opts?.permissionCeiling, teammate) }
      : {}),
  };
}

/** Two ceilings as one list, every bound of which holds. */
function bothBounds(
  a: TurnPermissionCeiling | undefined,
  b: TurnPermissionCeiling
): TurnPermissionCeiling {
  if (a === undefined) return b;
  const list = (c: TurnPermissionCeiling) =>
    (Array.isArray(c) ? c : [c]) as readonly TurnPermissionBound[];
  return [...list(a), ...list(b)] as TurnPermissionCeiling;
}

/**
 * Outermost at the seam, so the level record and the marks both see it: a turn in a chat that
 * took in words DorkOS cannot vouch for carries the outsider mark until the owner's own clean
 * turn (`held-chat-mark.ts`, DOR-4515).
 */
export function markHeldChats(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (
        (prop === 'sendMessage' || prop === 'executeCommandIntent') &&
        typeof target[prop] === 'function'
      ) {
        const start = (
          target[prop] as (
            id: string,
            input: unknown,
            opts?: MessageOpts
          ) => AsyncGenerator<StreamEvent>
        ).bind(target);
        return (sessionId: string, input: unknown, opts?: MessageOpts) =>
          start(sessionId, input, withLateMarks(sessionId, withHeldChatMark(sessionId, opts)));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
