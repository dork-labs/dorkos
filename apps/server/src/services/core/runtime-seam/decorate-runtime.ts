/**
 * The decorators every runtime is wrapped in at the registry's one
 * registration seam (`RuntimeRegistry.register`), which every turn passes
 * through: the interactive composer, a room reply, a scheduled run and a relay
 * delivery all resolve their runtime from there (DOR-1654).
 *
 * @module services/core/runtime-seam/decorate-runtime
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { recordTurnStarters } from '../../session/origin/active-turn-starter.js';
import { traceRuntime, watchRuntimeSignin } from '../../telemetry/index.js';
import { holdAwakeDuringTurns } from '../keep-awake/hold-during-turn.js';
import { recordToolUse } from '../../runtimes/shared/tools/record-tool-use.js';
import {
  holdPausedAgents,
  isSessionPaused,
  waitForTurnSlot,
} from '../../session/turn-port/pause/hold-paused-turns.js';
import { keepAwakeService } from '../keep-awake/keep-awake-service.js';
import { reportEmptyTurns } from './report-empty-turns.js';
import { waitForTurnTools } from './wait-for-turn-tools.js';
import { attachTurnRules } from './attach-turn-rules.js';
import { spaceTurns } from '@dorkos/shared/space-turn-port';

/** What the seam reads about a session from the registry that stores it. */
export interface SessionReads {
  /** A session's stored permission mode, synchronously; a failure reads as none. */
  storedPermissionModeOf(sessionId: string): string | null | undefined;
  /** The agent recorded for a session at launch, when there is one. */
  getSessionAgentPath?(sessionId: string): Promise<string | null | undefined>;
}

/**
 * Wrap one runtime in every registration-seam decorator, innermost first:
 *
 * The innermost display provenance scope follows the send’s own lifetime,
 * including errors and early returns. It changes no arguments or authority.
 *
 * On the runtime itself, **the wait for a turn's tools** holds a turn that
 * starts while the mini apps' first scan runs, briefly, so the tool list its
 * runtime builds at launch has their tools (`wait-for-turn-tools.ts`).
 *
 * Just outside that, **the empty-turn report** (DOR-3606) sits on the runtime,
 * so every decorator above, tracing and the run record among them, sees its
 * error as the runtime's own, and every stop that reaches the runtime passes it
 * on the way in.
 *
 * 0. **The agent's level** (DOR-3175) holds every turn to its agent's
 *    current level before anything records it, so the level a turn hands on
 *    is the one it really runs at. Innermost but for the record, and outside
 *    it on purpose: inside, the record would note the unbounded level.
 * 1. **The turn-level record and the turn marks** read nothing the others add
 *    and must see every send, so a turn another agent's post starts can be
 *    held to the level its author's turn ran at (spec `trusted-by-default-flip`
 *    §4), and the marks a turn carries take effect after its level is recorded
 *    (`recordTurnLevels` returns the record wrapped in `applyTurnMarks`,
 *    DOR-3036; `turn-marks-seam.census.test.ts` proves every runtime has it).
 * 2. **The teammate meter** reads what each turn a teammate started cost, for
 *    that space's monthly limit (DOR-2956). It passes every other turn through
 *    untouched, and sees a teammate's turn whether or not tracing is on.
 *    It comes wrapped in the carry-on bound (`carry-on-ceiling.ts`), which reads a chat's
 *    bound again as a turn DorkOS started on its own begins.
 * 3. **Tracing** covers every runtime call when debug tracing is on, and leaves
 *    the runtime untouched (zero overhead) when off, so no span code leaks into
 *    the runtime adapters.
 * 4. **The sign-in watch** sits outside tracing so it is always present: a
 *    credential failure has to reach the operator whether or not anybody
 *    turned tracing on.
 * 5. **The audit record** of every tool call (spec `audit-trail` PR3) sits
 *    just inside keep-awake: it only reads the tool events passing through,
 *    and must see every turn, whoever started it.
 * 6. **Keep-awake** wraps outermost so its hold spans everything inside it: the
 *    computer stays awake for as long as the caller is consuming the turn,
 *    whoever the caller is (spec `keep-awake`), and through any background
 *    work the turn leaves running. It asks the pause service directly for the
 *    turns the agent starts on its own, which the pause hold outside it cannot
 *    refuse before they reach it.
 * 7. **The pause hold** wraps everything but the wait below: a turn for a paused agent is refused
 *    before any decorator inside sees it, so a held turn keeps nothing awake
 *    and records no tool use, and every turn that does run can be stopped by a
 *    pause (spec `audit-trail` PR5).
 *
 * 8. **The wait for an agent program** is outside even that, so everything above
 *    is decided once the turn can really start (`session/turn-port/pause/wait-for-turn-slot.ts`).
 *
 * The level record, the agent's level and the teammate meter are the space
 * side's (`space-turn-port.ts`), filled before any runtime registers. A runtime
 * registered with nothing filled in refuses every turn.
 *
 * @param runtime - The runtime being registered.
 * @param sessions - What the registry knows about each session: its stored
 *   permission mode (synchronously), and the agent recorded for it at launch.
 */
export function decorateRuntime(runtime: AgentRuntime, sessions: SessionReads): AgentRuntime {
  const storedModeOf = (sessionId: string) => sessions.storedPermissionModeOf(sessionId);
  const recordedAgentOf = sessions.getSessionAgentPath
    ? (sessionId: string) => sessions.getSessionAgentPath!(sessionId)
    : undefined;
  const space = spaceTurns();
  return waitForTurnSlot(
    holdPausedAgents(
      holdAwakeDuringTurns(
        recordToolUse(
          watchRuntimeSignin(
            traceRuntime(
              space.meterTeammates(
                space.boundToAgentLevel(
                  space.recordLevels(
                    attachTurnRules(
                      recordTurnStarters(reportEmptyTurns(waitForTurnTools(runtime)))
                    ),
                    storedModeOf
                  ),
                  {
                    storedModeOf,
                    ...(recordedAgentOf ? { recordedAgentOf } : {}),
                  }
                )
              )
            )
          ),
          recordedAgentOf
        ),
        keepAwakeService,
        (sessionId) => isSessionPaused(runtime, sessionId)
      )
    )
  );
}
