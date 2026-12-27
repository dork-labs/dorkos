/**
 * How this server wires each turn's rules object (spec `computer-side-starts-alone` §5.2): every
 * turn holds its run's object, built on the space side, or is refused (Security's C2); the object
 * is renewed while held, kept past the stream's end while the run's background work runs, and let
 * go when that work ends or the deadline after the run passes (C4); a chat a runtime renames
 * mid-turn keeps its runs' objects under the new id (C5).
 *
 * One function, so boot and the server's test setup wire it the same way.
 *
 * @module startup/runtimes/turn-rules-wiring
 */
import { raisedRules, type TurnRules } from '@dorkos/shared/turn-rules';
import {
  setTurnRulesAttach,
  type TurnRulesAttach,
} from '../../services/core/runtime-seam/attach-turn-rules.js';
import { homeOf, resolveAgentHome } from '../../services/core/agent-identity/agent-home.js';
import { toolsHeldInAMarkedTurn } from '../../services/core/capabilities/catalog/tool-visibility.js';
import {
  followRunningTurn,
  setOutsiderMarkListener,
} from '../../services/core/turn-power/running-turn-marks.js';
import { marksOf } from '../../services/core/turn-power/turn-levels.js';
import { marksNow } from '../../services/core/turn-power/turn-rules/held-marks.js';
import { noteLaunchHome } from '../../services/core/turn-power/turn-rules/launch-home.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
  type TurnRulesInput,
} from '../../services/core/turn-power/turn-rules/builder.js';
import { setTurnRulesReader } from '../../services/runtimes/shared/policy/turn-chosen-mode.js';
import {
  setTurnMarkReads,
  type StagedLaunchRequest,
} from '../../services/runtimes/shared/policy/turn-marks-held.js';
import { everyIdOf, primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { onDurableSessionRekey } from '../../services/session/turn-identity/durable-rekey.js';
import {
  aliasTurnRules,
  chatIsMarked,
  holdTurnRulesForRun,
  noteLateMark,
  onTurnRulesMarked,
  raiseTurnRules,
  tellMarked,
  turnRulesOf,
} from '../../services/session/turn-port/turn-rules/holder.js';
import { turnToolList } from './turn-tool-list.js';

/**
 * Build one send's object, hold it, and follow the mark stores for it: a mark that lands while the
 * run, or its background work, holds the object is added to it (C23b part 3, ruling A). A home or a
 * store that cannot be read throws, so the send is refused (C2).
 *
 * @param request - The send, as the registration seam hands it.
 */
function holdFollowedTurn(
  request: Omit<Parameters<TurnRulesAttach>[0], 'cwd' | 'toolsCwd' | 'carriesReads'> &
    Pick<TurnRulesInput, 'tools' | 'home'>
): ReturnType<typeof holdTurnRulesForRun> {
  const { sessionId, runId, home } = request;
  const hold = holdTurnRulesForRun(
    buildTurnRules({
      ...request,
      chatIds: everyIdOf(sessionId),
      heldTools: toolsHeldInAMarkedTurn(),
    }),
    TURN_RULES_LEASE_MS
  );
  followRunningTurn(everyIdOf(sessionId), primaryOf(sessionId), (ids, landed) => {
    const now = marksNow(ids, home, landed);
    const heldTools = now.marks.outsider ? toolsHeldInAMarkedTurn() : [];
    return raiseTurnRules(sessionId, runId, { ...now, heldTools });
  });
  return hold;
}

/**
 * {@link holdFollowedTurn} for the agent the turn launches as, with the list of tools it is shown
 * computed first. Who that is, if anyone, is kept for what the turn reads ({@link noteLaunchHome}).
 */
const attachTurn: TurnRulesAttach = async ({
  cwd,
  toolsCwd = cwd,
  carriesReads,
  forAgent,
  ...request
}) => {
  const { sessionId } = request;
  const home = homeOf(resolveAgentHome(cwd, forAgent));
  const tools = await turnToolList(resolveAgentHome(toolsCwd, forAgent), sessionId);
  const hold = holdFollowedTurn({
    ...request,
    ...(home !== undefined ? { home } : {}),
    ...(tools ? { tools } : {}),
  });
  const also = carriesReads && {
    sent: homeOf(resolveAgentHome(carriesReads.sentCwd, forAgent)),
    named: forAgent !== undefined,
  };
  noteLaunchHome(sessionId, home, also);
  return hold;
};

/**
 * The rules a chat's next turn would start with, for a process started only to stage a note: built
 * from the same list and marks, and nothing holds it. Marks under any id the chat goes by count, and
 * one that cannot be read counts as marked.
 */
async function stagedRules({ ids, cwd }: StagedLaunchRequest): Promise<TurnRules> {
  const sent = ids.filter((id): id is string => id !== undefined);
  const known = [...new Set(sent.flatMap(everyIdOf))];
  const sessionId = sent.at(-1)!;
  const anchor = resolveAgentHome(cwd);
  const home = homeOf(anchor);
  const tools = await turnToolList(anchor, sessionId);
  const now = marksNow(known, home);
  return raisedRules(
    buildTurnRules({
      computerId: 'local',
      sessionId,
      chatIds: known,
      ...(home !== undefined ? { home } : {}),
      ...(tools ? { tools } : {}),
    }),
    { ...now, heldTools: [] }
  );
}

let stopAliasing: (() => void) | undefined;

/**
 * Wire the rules object: the seam's build-and-hold, the runtimes' reader, and the rename carry.
 * Calling it again wires the same things once.
 *
 * @returns The build-and-hold it wired, for the server's test setup.
 */
export function wireTurnRules(): { hold: typeof holdFollowedTurn } {
  setTurnRulesAttach(attachTurn);
  setTurnRulesReader(turnRulesOf);
  setTurnMarkReads({
    watch: onTurnRulesMarked,
    // A chat no turn of this process has run in yet (a new one, or after a restart) is the space's to say.
    // While a marked turn is still starting, only its record says so. Either one marks it.
    chatMarked: (chatId) =>
      chatIsMarked(chatId) === true ||
      everyIdOf(chatId).some((id) => marksOf(id, undefined).outsider === true),
    staged: stagedRules,
  });
  setOutsiderMarkListener({ landed: tellMarked, late: noteLateMark });
  stopAliasing?.();
  stopAliasing = onDurableSessionRekey(aliasTurnRules);
  return { hold: holdFollowedTurn };
}
