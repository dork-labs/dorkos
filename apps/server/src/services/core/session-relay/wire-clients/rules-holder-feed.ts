/**
 * The rules holder's feed on an agent computer (spec
 * `space-computer-contract` §5.6, `computer-side-starts-alone` §5.2, step W20
 * S2): each send's rules object, built from the copy the home signed for its
 * run, and the check every read of it passes.
 *
 * Only a signed copy decides. The object is the copy's own rules, with the
 * bound the send really runs under. A send with no valid copy, for a run this
 * computer does not hold, in another chat, or under a bound that leaves one of
 * the copy's out, is refused by a throw.
 *
 * The holder keeps the object for as long as the process works; this feed says
 * at each read whether it still decides: while the deciding run's copy is good
 * on both clocks ({@link ComputerRules.validCopy}), in its turn, and says what
 * the object was built from. After its own turn a run decides nothing: a turn
 * the runtime then opens by itself needs a copy signed for its own id
 * ({@link HeldTurns.decidingRun}). A copy that only raised marks still decides,
 * with those marks added; one this computer raised itself is on the object and
 * stays there (`local-marks.ts`); any other change refuses every read, and stops the
 * turn (`live-rules.ts`).
 *
 * @module services/core/session-relay/wire-clients/rules-holder-feed
 */
import { isDeepStrictEqual } from 'node:util';
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { TURN_RULES_LABEL, deepFreeze, type TurnRules } from '@dorkos/shared/turn-rules';
import { RULES_COPY_MAX_LIFE_MS, type RulesCopyRules } from '@dorkos/shared/wire/rules';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import type { HeldTurns } from './held-turns.js';
import { onlyRaisesMarks, withMarksOf, type LiveRules } from './live-rules.js';
import { asMarked } from './local-marks.js';

/** The answer to a send no signed copy decides. */
class NoRulesCopyError extends Error {
  /**
   * Refuse a send.
   *
   * @param why - What is missing, for the log.
   */
  constructor(why: string) {
    super(`No rules copy from this computer’s home decides this turn: ${why}.`);
    this.name = 'NoRulesCopyError';
  }
}

/** One send, as the registration seam names it. */
interface RulesSend {
  computerId: string;
  runId: string;
  sessionId: string;
  permissionCeiling?: TurnPermissionCeiling;
  unattended: boolean;
}

/** Builds each send's rules object from its run's copy, and checks each read of it. */
export interface RulesHolderFeed {
  /** Build one send's object; a throw refuses the turn. */
  build(send: RulesSend): TurnRules;
  /** The held object as it decides now, or `undefined` when it decides nothing. */
  current(object: TurnRules): TurnRules | undefined;
  /** How long a held object lasts before the holder renews it; {@link current} ends it sooner. */
  readonly leaseMs: number;
}

/** A ceiling's bounds, as a list; `null` for none. */
function boundsOf(ceiling: unknown): readonly TurnPermissionBound[] | null {
  if (ceiling === undefined || ceiling === null) return null;
  return (Array.isArray(ceiling) ? ceiling : [ceiling]) as readonly TurnPermissionBound[];
}

/** Whether a send's ceiling is at least as strict as the copy's: every bound of it is there. */
function keepsBounds(sent: unknown, signed: unknown): boolean {
  const own = boundsOf(signed);
  if (own === null) return true;
  const all = boundsOf(sent);
  if (all === null) return false;
  // An empty list is read-only, the strictest there is.
  if (all.length === 0) return true;
  if (own.length === 0) return false;
  return own.every((bound) => all.some((one) => isDeepStrictEqual(one, bound)));
}

/**
 * The ceiling a start is sent with: its own, and the bounds of the copy the
 * home signed, so neither can loosen the other.
 *
 * @param sent - The start's own ceiling.
 * @param signed - The signed copy's `level`.
 */
export function strictestOf(
  sent: TurnPermissionCeiling | undefined,
  signed: RulesCopyRules['level']
): TurnPermissionCeiling | undefined {
  if (keepsBounds(sent, signed)) return sent;
  const own = boundsOf(signed)!;
  if (sent === undefined || own.length === 0) return signed as TurnPermissionCeiling;
  return [...boundsOf(sent)!, ...own] as TurnPermissionCeiling;
}

/**
 * Build the feed over this computer's copies and held runs.
 *
 * @param rules - The signed copies.
 * @param turns - The runs held here.
 * @param live - The copy each running turn runs under.
 * @param chatKeyOf - The id a chat is kept under here.
 */
export function rulesHolderFeed(
  rules: Pick<ComputerRules, 'validCopy' | 'decides'>,
  turns: Pick<HeldTurns, 'get' | 'holds' | 'chatOf' | 'decidingRun'>,
  live: Pick<LiveRules, 'built' | 'rulesOf'>,
  chatKeyOf: (sessionId: string) => string
): RulesHolderFeed {
  return {
    leaseMs: RULES_COPY_MAX_LIFE_MS,
    build(send) {
      if (!turns.holds(send.runId)) throw new NoRulesCopyError('the run is not held here');
      if (turns.chatOf(send.runId) !== chatKeyOf(send.sessionId))
        throw new NoRulesCopyError('the copy is for another chat');
      const valid = rules.validCopy(send.runId);
      if (!valid || !rules.decides(send.runId)) throw new NoRulesCopyError('it has no valid copy');
      const { copy } = valid;
      if (!keepsBounds(send.permissionCeiling, copy.rules.level))
        throw new NoRulesCopyError('the send leaves out a bound the copy sets');
      live.built(send.runId, send.sessionId, copy);
      const object: TurnRules = {
        ...structuredClone(copy.rules),
        label: TURN_RULES_LABEL,
        version: copy.version,
        computerId: copy.computerId,
        runId: send.runId,
        sessionId: send.sessionId,
        // The bound the send runs under, never looser than the copy's (checked above).
        level: (send.permissionCeiling ?? null) as TurnRules['level'],
        unattended: send.unattended || copy.rules.unattended,
        // The holder keeps it this long; `current` cuts every read to the copy's own end.
        notAfter: Date.now() + RULES_COPY_MAX_LIFE_MS,
      };
      return turns.get(send.runId)?.startsMarked ? asMarked(object) : object;
    },
    current(object) {
      const { runId, sessionId } = object;
      const built = runId === undefined ? undefined : live.rulesOf(runId);
      if (runId === undefined || !built) return undefined;
      const deciding = turns.decidingRun(runId, sessionId);
      if (deciding === undefined || !rules.decides(deciding)) return undefined;
      const valid = rules.validCopy(deciding);
      if (!valid || !onlyRaisesMarks(built, valid.copy.rules)) return undefined;
      return deepFreeze({
        ...structuredClone(withMarksOf(object, valid.copy.rules)),
        notAfter: Math.min(object.notAfter, valid.notAfter),
      });
    },
  };
}
