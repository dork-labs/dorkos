/**
 * The space side's reads for a call from a run's background work, composed at
 * boot (spec `computer-side-starts-alone` §5.1, conditions 1 to 5; C11-3).
 *
 * The tools port's run rule asks these at each call: the run by id, whether
 * it registered the helper, the level and marks it ended at, whether its agent
 * is paused or its level lowered, and whether its chat has ended. Each is read
 * from the space's own records at that moment, never kept from the run's
 * start. After a call the port tells {@link BackgroundCalls.called}, which
 * writes the call's audit record with the marks it was decided at (the run's
 * metering follows from it, `background-calls.ts`). Nothing is written back
 * onto the run's frozen level or marks.
 *
 * Boot wires one set ({@link setBackgroundCalls}); until then every call from
 * background work is refused.
 *
 * @module startup/agent-tool-reach/background-call-reads
 */
import { eq, runBackgroundWork, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { isNoLooserThan, levelOfMode } from '@dorkos/shared/permission-semantics';
import { logger } from '../../lib/logger.js';
import { marksOf } from '../../services/core/turn-power/turn-levels.js';
import type { TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { auditTrail } from '../../services/record/audit/audit-trail.js';
import { createRunBackgroundWork } from '../../services/runs/run-background-work.js';
import { getRunRecord, type RunStore } from '../../services/runs/index.js';
import { createRunTurnLevels } from '../../services/runs/turn-levels/run-turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { resolveAgentLaunchLevel } from '../../services/session/resolution/agent-launch-level.js';
import type { BackgroundCalls } from '../../services/tools-port/index.js';
import { recordBackgroundToolCall, recordLiveHelperToolCall } from './background-calls.js';
import { chatHasEnded } from './chat-ended.js';

/** The runtime whose in-process calls these reads answer: only Claude Code's reach here. */
const IN_PROCESS_RUNTIME = 'claude-code';

/** What the reads are composed from. */
export interface BackgroundCallsDeps {
  /** The machine store. */
  readonly db: Db;
  /** An agent's home folder by its mesh id, read at the call; none before Mesh runs. */
  readonly homeOf: (agentId: string) => string | undefined;
  /** Whether the agent is paused now; defaults to the pause service. */
  readonly paused?: (agentId: string) => boolean;
  /** The agent's level now, on Claude Code; defaults to the level a new chat of it starts at. */
  readonly levelOf?: (agentId: string) => Promise<TurnPermissionLevel | undefined>;
  /** The chat's marks now; defaults to the turn-power record of the chat (`marksOf`). Tests only. */
  readonly marksNow?: (chatId: string, agentHome: string | undefined) => TurnMarks | undefined;
}

/** The run record's store; reads before boot installed it throw, so the call is refused. */
function storeNow(): RunStore {
  const store = getRunRecord()?.store;
  if (!store) throw new Error('The run record is not installed.');
  return store;
}

/**
 * Whether the space's own pause service holds the agent paused now: the run
 * rule's pause read for every call, live or background (Security M1b).
 *
 * @param agentId - The agent's mesh id.
 */
export function agentPausedOnSpace(agentId: string): boolean {
  return agentPause()?.isPaused(agentId) !== undefined;
}

/**
 * Compose the reads.
 *
 * @param deps - The machine store, where agents live, and in tests the pause and level reads.
 */
export function createBackgroundCalls(deps: BackgroundCallsDeps): BackgroundCalls {
  const { db } = deps;
  const paused = deps.paused ?? agentPausedOnSpace;
  /** The agent's level now: the level a new chat of it starts at, held to what a person set. */
  const levelOf =
    deps.levelOf ??
    (async (agentId: string) => {
      const agentPath = deps.homeOf(agentId);
      if (agentPath === undefined) return undefined;
      const capabilities = CLAUDE_CODE_CAPABILITIES;
      const { mode } = await resolveAgentLaunchLevel({ agentPath, capabilities });
      const declared = capabilities.permissionModes;
      return levelOfMode(declared, mode ?? declared.default);
    });
  return {
    runOfChat: (chatId, runId) => storeNow().getForChat(runId, chatId),
    registered: (runId, backgroundWorkId) =>
      createRunBackgroundWork(db, storeNow()).registered(runId, backgroundWorkId) !== undefined,
    runsRegistering: (chatId, backgroundWorkId) => {
      const store = storeNow();
      return db
        .select({ runId: runBackgroundWork.runId })
        .from(runBackgroundWork)
        .where(eq(runBackgroundWork.backgroundWorkId, backgroundWorkId))
        .all()
        .map((row) => row.runId)
        .filter((runId) => store.getForChat(runId, chatId) !== undefined);
    },
    chatMarksNow: (chatId, agentId) => {
      const marks = (deps.marksNow ?? marksOf)(chatId, deps.homeOf(agentId));
      if (marks === undefined) return undefined;
      const { outsider, teammate } = marks;
      return { ...(outsider ? { outsider } : {}), ...(teammate !== undefined ? { teammate } : {}) };
    },
    recordable: (runId) =>
      auditTrail()?.accounts !== undefined &&
      createRunTurnLevels(storeNow()).of(runId) !== undefined,
    frozenLevel: (runId) => {
      const row = createRunTurnLevels(storeNow()).of(runId);
      return row ? { level: row.level, marks: row.marks } : undefined;
    },
    agentPaused: paused,
    async agentLevelAdmits(agentId, level) {
      const now = await levelOf(agentId);
      // Unknown is not a level: an agent whose level cannot be read admits nothing.
      if (now === undefined || !isNoLooserThan(now, level)) return false;
      // Auto fits only under a level that is itself Auto or never asks, as a mode does.
      return level.auto !== true || now.auto === true || now.asks === 'never';
    },
    chatEnded(chatId, runId) {
      const run = storeNow().getForChat(runId, chatId);
      return run === undefined || chatHasEnded(db, chatId, run.seat);
    },
    called(done) {
      try {
        const store = storeNow();
        const run = store.get(done.runId);
        if (run && done.live) {
          const home = deps.homeOf(done.agentId);
          recordLiveHelperToolCall({
            run,
            helperId: done.backgroundWorkId,
            tool: done.tool,
            runtime: run.runtime ?? IN_PROCESS_RUNTIME,
            agentId: done.agentId,
            ...(home !== undefined ? { agentHome: home } : {}),
            outcome: done.outcome,
          });
          return;
        }
        const frozen = createRunTurnLevels(store).of(done.runId);
        if (!run || !frozen) return;
        const agentHome = deps.homeOf(done.agentId);
        recordBackgroundToolCall({
          run,
          // The marks the call was decided at: frozen and the chat's at the call (C11-3).
          frozen: done.marks ? { ...frozen, marks: done.marks } : frozen,
          backgroundWorkId: done.backgroundWorkId,
          tool: done.tool,
          runtime: run.runtime ?? IN_PROCESS_RUNTIME,
          agentId: done.agentId,
          ...(agentHome !== undefined ? { agentHome } : {}),
          outcome: done.outcome,
        });
      } catch (error) {
        logger.warn('[tools-port] a background call could not be recorded', {
          runId: done.runId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

let wired: BackgroundCalls | undefined;

/**
 * Wire the reads boot composed, or clear them (tests).
 *
 * @param calls - The reads, or `undefined` to refuse every call from background work.
 */
export function setBackgroundCalls(calls: BackgroundCalls | undefined): void {
  wired = calls;
}

/** The reads boot wired, or `undefined` before it did. */
export function backgroundCalls(): BackgroundCalls | undefined {
  return wired;
}
