/**
 * The ceiling every turn DorkOS starts on its own in a chat carries: what the chat's
 * latest turn left on it when it was held or ran for a teammate. The wakes that carry the chat itself on
 * read {@link ceilingForCarryOn}: after its background work ended
 * (`runs/effects/background-wake.ts`), to deliver an approval's answer, after an
 * MCP sign-in, for work a restart cut short, to resume after an account's
 * reset, and to continue a turn a restart cut. The advisor's own move to another
 * account reads {@link ceilingForAutomaticMove}: a plain hold, because its new
 * chat reads the old one's words in its seed.
 *
 * Two bounds, either or both:
 *
 * - the chat's hold ({@link ceilingForContinuation}), when its latest turn read
 *   words DorkOS cannot vouch for: the limit that turn itself started with, and
 *   its mark, so carrying on after a restart neither lowers nor raises it. The
 *   runtime's default when a stranger started it, or when its limit is not known;
 * - a teammate's limit ({@link ceilingCarrying}): when a teammate's room turn
 *   started the chain the chat's latest turn ran in (a spin-off started from
 *   it, say), the woken turn stays inside that teammate's limit and meter, as
 *   the turn that set the work going did. Without it the wake would run at the
 *   owner's full level. After a restart it is read from the chat's row
 *   (`chat-turn-record.ts`).
 *
 * When a key below Full autonomy started the turn being carried on, that key's limit holds too
 * (`TurnPermissionLevel.byKey`). It is read from what that turn started with, never from the key's
 * settings now.
 *
 * @module services/core/turn-power/carry-on-ceiling
 */
import type {
  AgentRuntime,
  MessageOpts,
  TeammateOrigin,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
import { chatKeys, chatLaunchedByBinding, lastTurnHeld, turnHoldOf } from './continuation-hold.js';
import {
  bothHold,
  joinCeilings,
  limitToCarryOn,
  type CarryOnBound,
} from '@dorkos/shared/merged-holds';
import { ceilingIsByKey } from '@dorkos/shared/permission-semantics';
import { chatKeyLimit } from './chat-row/chat-key-limit.js';
import { latestTurnLevelAmong } from './turn-levels.js';
import {
  storedTeammatesOf,
  TEAMMATES_UNREADABLE,
  teammatesRaisedElsewhere,
} from './chat-row/chat-turn-record.js';
import { ceilingCarrying } from './turn-marks.js';

/**
 * What the chat's hold gives a turn that picks the chat up on its own; nothing when its latest
 * turn was not held. The runtime's default is named as a continuation's (`continuationHold`), so
 * the turn it clamps never records itself as held. While the process that ran the held turn is up
 * it carries no mark of its own, because that process still knows what the turn read; a hold an
 * earlier process left carries the mark, until a turn that is not held. A chat a Telegram or Slack
 * binding started always gets this hold, beside its turn's own limit: a mark without it would
 * record its bridge as a stranger's for good (`noteBridgedSender`).
 *
 * @param sessionId - The chat.
 * @internal Exported for testing.
 */
export function ceilingForContinuation(sessionId: string): CarryOnBound {
  const { held, limit, earlier } = turnHoldOf(sessionId);
  if (!held) return {};
  const { holds, ...own } = limitToCarryOn(limit);
  if (holds || chatLaunchedByBinding(sessionId)) {
    const hold: CarryOnBound = {
      permissionCeiling: 'runtime-default',
      continuationHold: true,
      ...(earlier ? { carriedMarks: { outsider: true } } : {}),
    };
    return bothHold(hold, own);
  }
  return { ...own, carriedMarks: { outsider: true } };
}

/**
 * The bound for any turn DorkOS starts on its own to carry a chat on, as the spread a start
 * takes. A turn a person starts never reads it.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function ceilingForCarryOn(sessionId: string): CarryOnBound {
  const teammate = teammateLimitOf(sessionId);
  const bound = bothHold(
    ceilingForContinuation(sessionId),
    teammate === undefined ? {} : { permissionCeiling: teammate }
  );
  return { ...withChatKeyLimit(sessionId, bound), continues: true };
}

/**
 * The ceiling for the advisor's own move of a chat to another account: a plain hold, never a
 * continuation's, because the new chat READS the old one's words in its seed,
 * and the limit of a teammate whose room turn started the chain. A person's own move never reads it.
 *
 * @param sessionId - The chat being moved, by any id it answers to.
 * @param asked - The ceiling the move was asked with (a network request's), which stands in for
 *   the hold; the teammate's limit is added to it all the same.
 */
export function ceilingForAutomaticMove(
  sessionId: string,
  asked?: TurnPermissionCeiling
): TurnPermissionCeiling | undefined {
  const held = lastTurnHeld(sessionId) ? 'runtime-default' : undefined;
  const permissionCeiling = joinCeilings(asked ?? held, teammateLimitOf(sessionId));
  return withChatKeyLimit(sessionId, permissionCeiling === undefined ? {} : { permissionCeiling })
    .permissionCeiling;
}

/** A bound with the limit of the key that started the chat's latest turn added ({@link chatKeyLimit}). */
function withChatKeyLimit(sessionId: string, bound: CarryOnBound): CarryOnBound {
  if (ceilingIsByKey(bound.permissionCeiling)) return bound;
  const limit = chatKeyLimit(sessionId);
  return limit === undefined
    ? bound
    : { ...bound, permissionCeiling: joinCeilings(bound.permissionCeiling, limit) };
}

/**
 * The limit of the teammate whose room turn started the chat's chain, when the chat's latest turn
 * ran in one; else none.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
function teammateLimitOf(sessionId: string): TurnPermissionCeiling | undefined {
  // The latest turn under any id the chat answers to, by when it was sent: a rename leaves an
  // older record under the first id, and only the turn that ran last says whose chain it is.
  // With none in this process (a restart), or a turn on another computer since, the chat's row
  // says what that turn carried (DOR-5752).
  const elsewhere = teammatesRaisedElsewhere(sessionId);
  const latest = elsewhere === true ? undefined : latestTurnLevelAmong(chatKeys(sessionId));
  if (latest !== undefined && elsewhere === false) return teammateCeiling(latest.teammate);
  // A row that cannot be read holds the turn to the runtime's default, which marks it too.
  const stored = storedTeammatesOf(sessionId);
  if (stored === TEAMMATES_UNREADABLE) return 'runtime-default';
  // When this process cannot tell whether a turn ran elsewhere since, both limits hold.
  return teammateCeiling(mergeTeammateOrigins(stored, latest?.teammate));
}

/** The ceiling that carries these teammates' limits; none for no teammate. */
function teammateCeiling(
  teammate: readonly TeammateOrigin[] | undefined
): TurnPermissionCeiling | undefined {
  return teammate !== undefined ? ceilingCarrying({ teammate }) : undefined;
}

/**
 * The options a turn starts with: for one that carries its chat on, the bound it was saved with
 * joined to the chat's bound now, as it may have waited since behind other turns; any other
 * turn's are left alone.
 *
 * @param sessionId - The chat.
 * @param opts - The options the turn was sent with.
 */
export function withBoundNow<T extends Pick<MessageOpts, keyof CarryOnBound>>(
  sessionId: string,
  opts: T
): Omit<T, keyof CarryOnBound> & Pick<MessageOpts, keyof CarryOnBound> {
  if (opts.continues !== true) return opts;
  const { permissionCeiling, continuationHold, carriedMarks, continues: _again, ...rest } = opts;
  const saved: CarryOnBound = {
    ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    ...(continuationHold ? { continuationHold } : {}),
    ...(carriedMarks?.outsider ? { carriedMarks: { outsider: true } } : {}),
  };
  return { ...rest, ...bothHold(saved, ceilingForCarryOn(sessionId)), continues: true };
}

/**
 * Wrap a runtime so a turn that carries its chat on starts under the chat's bound as it is now,
 * as well as the one it was saved with. It only ever tightens. Put it outside the teammate meter,
 * so everything inside sees the joined bound.
 *
 * @param runtime - The runtime to wrap.
 */
export function boundCarryOnsAtLaunch(runtime: AgentRuntime): AgentRuntime {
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
          start(sessionId, input, opts && withBoundNow(sessionId, opts));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
