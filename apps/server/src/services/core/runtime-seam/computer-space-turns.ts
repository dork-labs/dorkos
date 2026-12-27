/**
 * The space side's half of a turn on a computer that runs apart from its home
 * (spec `computer-side-starts-alone` §7.3, C23b part 4).
 *
 * The home answers what it knows about a chat and an agent. This side holds
 * every send to the stricter of its own ceiling and the level of the rules
 * object its run holds, and refuses a send whose run holds none.
 *
 * The rule for the home: an object built for another computer carries the
 * agent's level; `level: null` means the home puts no bound on this run.
 *
 * @module services/core/runtime-seam/computer-space-turns
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { ceilingBounds } from '@dorkos/shared/permission-semantics';
import type { turnRulesOf } from '../../session/turn-port/turn-rules/holder.js';
import {
  TurnRulesRefusedError,
  type ExtensionWriteNotes,
  type SpaceTurns,
  type ToolCallReporter,
} from '@dorkos/shared/space-turn-port';

/**
 * What a home answers about the turns this computer runs. It has no say in how
 * a send is bounded, so it cannot hand in anything looser.
 */
export type HomeTurnAnswers = Omit<
  SpaceTurns,
  | 'recordLevels'
  | 'boundToAgentLevel'
  | 'meterTeammates'
  | 'withinRules'
  | 'toolCalls'
  | 'extensionWrites'
> & {
  /** Where tool calls go. Whether an approved read may run is not the home's to hand in here. */
  toolCalls: Omit<ToolCallReporter, 'recordApprovedRead'>;
};

/** The holder's read (`turnRulesOf`): the in-date object of one chat's run, or none. */
type HeldRules = typeof turnRulesOf;

/** The bytes a tool should leave are worked out here, so the home cannot vouch for a write made here. */
const VOUCHES_FOR_NOTHING: ExtensionWriteNotes = {
  starting: async () => undefined,
  done: async () => undefined,
  failed: () => undefined,
};

/** Hold one send to its run's rules object, or refuse it. */
function heldToRules<O extends MessageOpts>(
  heldRules: HeldRules,
  sessionId: string,
  opts: O | undefined
): O {
  const rules = opts?.runId ? heldRules(sessionId, opts.runId) : undefined;
  // The holder answers only for this chat and run, and only while the object is in date.
  if (!opts || !rules) throw new TurnRulesRefusedError('no rules object');
  // A looser starting mode is the home's to give (`agent-level-bound.ts`), never the sender's.
  const { levelPermissionMode: _dropped, ...rest } = opts;
  const own = opts.permissionCeiling;
  // `null` is the home saying "no bound", and only a held object can say it.
  if (rules.level === null) return rest as O;
  return {
    ...rest,
    permissionCeiling:
      own === undefined ? rules.level : [...ceilingBounds(own), ...ceilingBounds(rules.level)],
  } as O;
}

/**
 * The port a computer entry fills: the home's answers, with this computer's own
 * hold on every send.
 *
 * @param answers - What the home answers.
 * @param heldRules - This computer's own holder's read, never the home's.
 */
export function computerSpaceTurns(answers: HomeTurnAnswers, heldRules: HeldRules): SpaceTurns {
  return {
    ...answers,
    // These three are the home’s to do, so there is nothing to wrap here.
    recordLevels: (runtime) => runtime,
    boundToAgentLevel: (runtime) => runtime,
    meterTeammates: (runtime) => runtime,
    withinRules: (sessionId, opts) => heldToRules(heldRules, sessionId, opts),
    // An approved read needs its row written first, and a record sent home is not yet written.
    // Optional, so a home that answered nothing is refused by name (`requireSpaceTurns`), not here.
    toolCalls: {
      ...(answers as HomeTurnAnswers | undefined)?.toolCalls,
      recordApprovedRead: () => false,
    } as ToolCallReporter,
    extensionWrites: VOUCHES_FOR_NOTHING,
  };
}
