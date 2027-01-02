/**
 * What a rules copy that changes, ends or is dropped does to a turn already
 * running here (spec `space-computer-contract` §5.6, step W20 S4).
 *
 * One check ({@link LiveRules.check}) per run, after every put, renewal and
 * drop, and once a second for a copy whose life or runner lease ran out:
 *
 * - **The same copy again**, whatever its version and life: the turn goes on.
 * - **Only marks raised**: the turn goes on, and each rules object its chat
 *   holds takes them before the home hears that the copy arrived. This computer
 *   works that out itself, field by field, against the last copy the home
 *   signed, never against an object it raised here (`local-marks.ts`).
 * - **Anything else**, stricter or looser, and a copy that is gone: the run's
 *   rules end for good and the turn is stopped as `turn.stop` stops it. A put
 *   is acknowledged only once that stop is confirmed.
 *
 * A turn the runtime opened by itself has no copy at first. It is left alone
 * until its first one, and nothing it asks for is allowed meanwhile.
 *
 * @module services/core/session-relay/wire-clients/live-rules
 */
import { isDeepStrictEqual } from 'node:util';
import {
  TURN_RULES_LABEL,
  raisedRules,
  type TurnRules,
  type TurnRulesRaise,
} from '@dorkos/shared/turn-rules';
import type { RulesCopy, RulesCopyRules } from '@dorkos/shared/wire/rules';
import { logger } from '../../../../lib/logger.js';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import type { HeldTurn, HeldTurns } from './held-turns.js';

/** How often every live run is checked, for a copy whose time ran out. */
const CHECK_EVERY_MS = 1_000;

/** The most runs whose last signed copy is remembered, the oldest dropped first. */
const SIGNED_REMEMBERED = 1_024;

/** The last copy the home signed for a run, and the chat its rules object is held under. */
interface LastSigned {
  readonly copy: RulesCopy;
  readonly sessionId: string;
  /** The run as it was taken then: one sent again after a start that failed is another. */
  readonly run: HeldTurn | undefined;
}

/** What the check reads and does. */
export interface LiveRulesDeps {
  rules: Pick<ComputerRules, 'validCopy' | 'decides' | 'versionHeld' | 'end'>;
  turns: Pick<HeldTurns, 'get' | 'all' | 'chatRanIn'>;
  /** Add marks to the rules object a run holds in a chat, if it holds one. */
  raise(sessionId: string, runId: string, raise: TurnRulesRaise): void;
  /** A turn was built from a copy, or its copy now says more: what its chat is held to may be new. */
  held(chat: string, outside: boolean, sessionId: string): void;
  /** Stop a run as the home's own stop does; whether that is confirmed. */
  stop(runId: string): Promise<boolean>;
}

/** The marks a copy carries, as a held object takes them. */
function raiseOf({ marks, outsideText, tools }: RulesCopyRules): TurnRulesRaise {
  return { marks, outsideText, heldTools: tools.held };
}

/**
 * An object with the marks of a copy added.
 *
 * @param object - The held object.
 * @param signed - The copy's rules.
 */
export function withMarksOf(object: TurnRules, signed: RulesCopyRules): TurnRules {
  return raisedRules(object, raiseOf(signed));
}

/**
 * Whether rules are the same as others but for marks they raise. Any other
 * difference, one mark taken back or a field nobody knows included, is a no.
 *
 * @param before - The rules a turn runs under.
 * @param after - The rules it would run under.
 */
export function onlyRaisesMarks(before: RulesCopyRules, after: RulesCopyRules): boolean {
  if (isDeepStrictEqual(before, after)) return true;
  const envelope = {
    label: TURN_RULES_LABEL,
    version: 1,
    computerId: 'compared',
    sessionId: 'compared',
    notAfter: 0,
  } as const;
  const raised = withMarksOf({ ...structuredClone(before), ...envelope }, after);
  return isDeepStrictEqual(inOrder({ ...raised, version: 1 }), inOrder({ ...after, ...envelope }));
}

/** Rules with what they list put in one order: the home and this computer may add in another. */
function inOrder(rules: TurnRules): object {
  const teammate = rules.marks.teammate.map((origin) => JSON.stringify(origin)).sort();
  const held = [...rules.tools.held].sort();
  return { ...rules, marks: { ...rules.marks, teammate }, tools: { ...rules.tools, held } };
}

/** Whether a copy differs from the one before only in its version, its life and raised marks. */
function keepsTheTurn(before: RulesCopy, after: RulesCopy): boolean {
  const { version: _v, lifeMs: _l, rules: old, ...was } = before;
  const { version: _version, lifeMs: _life, rules, ...is } = after;
  return isDeepStrictEqual(was, is) && onlyRaisesMarks(old, rules);
}

/** Holds each running turn to the copy the home last signed for it. */
export class LiveRules {
  private readonly signed = new Map<string, LastSigned>();
  /** The runs being stopped here, so each is stopped once. */
  private readonly ending = new Map<string, Promise<boolean>>();

  /**
   * Check nothing yet.
   *
   * @param deps - See {@link LiveRulesDeps}.
   */
  constructor(private readonly deps: LiveRulesDeps) {}

  /**
   * A run's rules object was built from this copy.
   *
   * @param runId - The run.
   * @param sessionId - The chat the object is held under.
   * @param copy - The copy.
   */
  built(runId: string, sessionId: string, copy: RulesCopy): void {
    const run = this.deps.turns.get(runId);
    const last = this.signed.get(runId);
    this.signed.delete(runId);
    this.signed.set(runId, { copy, sessionId, run });
    if (this.signed.size > SIGNED_REMEMBERED) this.signed.delete(this.signed.keys().next().value!);
    // The same rules signed again, to renew them, say nothing new.
    if (run && !(last?.run === run && isDeepStrictEqual(last.copy.rules, copy.rules)))
      this.deps.held(run.chat, copy.rules.marks.outsider === true, sessionId);
  }

  /**
   * The rules a run's turn runs under, as the home last signed them.
   *
   * @param runId - The run.
   */
  rulesOf(runId: string): RulesCopyRules | undefined {
    return this.signed.get(runId)?.copy.rules;
  }

  /**
   * Hold one run to its copy as it is now. Whatever keeps its turn going is
   * done when this returns.
   *
   * @param runId - The run.
   * @returns `true` when the copy now decides, or no turn runs under it any more; a promise of
   *   that while the turn is stopped, `false` when its end can't be confirmed.
   */
  check(runId: string): boolean | Promise<boolean> {
    const { rules, turns } = this.deps;
    const run = turns.get(runId);
    if (!run || run.state === 'ended') return true;
    // Its rules are gone for good, and only another stop from the home tries again.
    if (run.unconfirmed) return false;
    const last = this.signed.get(runId);
    const before = last?.run === run ? last : undefined;
    const own = run.openedBy === 'runtime';
    if (own && !before && rules.versionHeld(runId) === 0) return true;
    const copy = rules.decides(runId) ? rules.validCopy(runId)?.copy : undefined;
    // Not built yet: its object is built from the copy held then.
    if (copy && !before && !own) return true;
    if (copy === undefined || (before && !keepsTheTurn(before.copy, copy))) return this.end(runId);
    if (before?.copy === copy) return true;
    this.built(runId, before?.sessionId ?? run.chat, copy);
    this.raiseChat(run.chat, raiseOf(copy.rules));
    return true;
  }

  /**
   * Check every live run once a second.
   *
   * @returns Stop checking.
   */
  watch(): () => void {
    const timer = setInterval(() => {
      for (const { runId } of this.deps.turns.all()) void this.check(runId);
    }, CHECK_EVERY_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /**
   * Every object the chat holds takes the marks, as on a Mac: one process runs all its work.
   *
   * @param chat - The chat, by the id it is kept under here.
   * @param raise - What is true of it now.
   */
  raiseChat(chat: string, raise: TurnRulesRaise): void {
    for (const [runId, { sessionId }] of this.signed)
      if (this.deps.turns.chatRanIn(runId) === chat) this.deps.raise(sessionId, runId, raise);
  }

  /** The run's rules go first, and for good: a copy signed later brings none of them back. */
  private end(runId: string): Promise<boolean> {
    const going = this.ending.get(runId);
    if (going) return going;
    const ending = this.endNow(runId).finally(() => this.ending.delete(runId));
    this.ending.set(runId, ending);
    return ending;
  }

  private async endNow(runId: string): Promise<boolean> {
    logger.info('[SessionRelay] A turn’s rules changed or ended, so it is stopped', { runId });
    this.deps.rules.end(runId);
    try {
      return await this.deps.stop(runId);
    } catch (error) {
      logger.warn('[SessionRelay] A turn whose rules changed could not be stopped', {
        runId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
}
