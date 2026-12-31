/**
 * The space side's record of background work's DorkOS tool calls (spec
 * `computer-side-starts-alone` §5.1, conditions 2 and 5; step C11-3).
 *
 * Three pieces, composed at boot because each reads more than one domain:
 *
 * - {@link turnLevelAtEnd}: what a run's turn ended at, read from this
 *   process's own record of the turn's level (`core/turn-power`), or, for a run
 *   on another computer, from the rules this home held it to; never from the
 *   computer. The run record freezes it with the run's ending.
 * - {@link recordBackgroundToolCall}: one audit record per call, tied to its
 *   run (`source.turnId`, the run's `dork:turn:` reference) and its item
 *   (`links.causedBy: helper:<id>`, as a helper's own tool calls are), carrying
 *   the run's origin, level and marks as the turn they belong to had them.
 * - {@link countBackgroundCallsInto}: the run's count of background calls and
 *   how long after its end the latest came, written by the space side from
 *   those audit records as they land. Nothing the helper or the computer
 *   reports is counted.
 *
 * @module startup/agent-tool-reach/background-calls
 */
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import { runReference } from '@dorkos/shared/turn-port';
import { logger } from '../../lib/logger.js';
import {
  lastTurnLevelOf,
  latestTurnLevelAmong,
  marksOf,
} from '../../services/core/turn-power/turn-levels.js';
import type { TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { remoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { getRunRecord, type TurnRun } from '../../services/runs/index.js';
import {
  createRunTurnLevels,
  type FrozenTurnLevel,
  type RunTurnLevel,
} from '../../services/runs/turn-levels/run-turn-levels.js';
import {
  hostOfRemoteOwner,
  isRemoteRunOwner,
} from '../../services/runs/wire-receipts/remote-owner.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';

/** The one runtime whose helpers call DorkOS tools after their turn, and whose modes decide them. */
const HELPER_RUNTIME = 'claude-code';

/**
 * The audit action of one DorkOS tool call from a run's background work.
 *
 * @internal Exported for testing.
 */
export const BACKGROUND_TOOL_ACTION = 'runtime.background_tool_used';

/**
 * The audit action of one DorkOS tool call a helper made while its turn was still running.
 *
 * @internal Exported for testing.
 */
export const LIVE_HELPER_TOOL_ACTION = 'runtime.helper_tool_used';

/**
 * The level and marks a run's turn ended at, as this process recorded them:
 * the newest record among the ids the chat answers to (the id the run keeps it
 * by, and the id it was filed under before a rename), by the order turns were
 * sent, so a record a rename left under the other id never wins over the turn
 * that just ended. The marks are read under the id that record is kept under.
 * `undefined` when this process recorded no level for it (a turn from before a
 * restart), which freezes nothing.
 *
 * A run on another computer has no such record here, and an earlier turn of its
 * chat on this computer may: that one is never read for it. It ends at the level
 * and marks this home held it to (`RemoteRunRules.levelNow`), or freezes nothing.
 *
 * @param run - The run, as it moves to `ended`.
 */
export function turnLevelAtEnd(
  run: Pick<TurnRun, 'id' | 'sessionId' | 'ownerEpoch' | 'runtime'>
): FrozenTurnLevel | undefined {
  if (isRemoteRunOwner(run.ownerEpoch)) {
    const held = run.runtime === HELPER_RUNTIME ? remoteRunRules()?.levelNow(run.id) : undefined;
    return held && frozenOf(held, held);
  }
  const ids = [...new Set([run.sessionId, primaryOf(run.sessionId)])];
  const level = latestTurnLevelAmong(ids);
  const id = ids.find((candidate) => level !== undefined && lastTurnLevelOf(candidate) === level);
  if (level === undefined || id === undefined) return undefined;
  // `marksOf` adds a read of outside text the turn's level record does not carry.
  return frozenOf(level, marksOf(id, undefined));
}

/** A level's power and a set of marks, apart, as the run record keeps them. */
function frozenOf(level: TurnPermissionLevel, marks: TurnMarks): FrozenTurnLevel {
  const { outsider: _outsider, teammate: _teammate, ...power } = level;
  const { outsider, teammate } = marks;
  return {
    level: power,
    marks: {
      ...(outsider ? { outsider } : {}),
      ...(teammate !== undefined ? { teammate } : {}),
    },
  };
}

/** Where a run's call came from: the computer that ran it, when that is not this one. */
function computerOf(ownerEpoch: string | null): { via?: 'computer'; hostId?: string } {
  const hostId = hostOfRemoteOwner(ownerEpoch);
  return hostId === null ? {} : { via: 'computer', hostId };
}

/** One DorkOS tool call from a run's registered background work, after the run ended. */
export interface BackgroundToolCall {
  /** The run it belongs to. */
  readonly run: Pick<TurnRun, 'id' | 'sessionId' | 'origin' | 'ownerEpoch'>;
  /** The run's frozen level and marks, as the call was decided at them. */
  readonly frozen: Pick<RunTurnLevel, 'level' | 'marks'>;
  /** The registered item it came from (the runtime's id for it). */
  readonly backgroundWorkId: string;
  /** The tool's listed name. */
  readonly tool: string;
  /** The runtime the run ran on. */
  readonly runtime: string;
  /** The agent's home folder, to name it as the team does; else its mesh id names it. */
  readonly agentHome?: string;
  /** The agent's mesh id. */
  readonly agentId: string;
  /** How it came out. A refused call is the run rule's log line, never a record here. */
  readonly outcome: 'ok' | 'failed';
}

/** How a turn was started, in a few plain words, for the record's reason. */
function originWords(origin: TurnOrigin | null): string {
  if (origin === null) return 'the agent itself';
  if (origin.kind === 'room')
    return origin.externalAuthor ? 'a room, from off this computer' : 'a room';
  return origin.kind;
}

/** The marks, in plain words; "none" for none. */
function marksWords(marks: RunTurnLevel['marks']): string {
  const words = [
    ...(marks.outsider ? ['outside words'] : []),
    ...(marks.teammate !== undefined ? [`a teammate (${marks.teammate.length})`] : []),
  ];
  return words.length > 0 ? words.join(', ') : 'none';
}

/**
 * Record one background call in the audit log, tied to its run and its item.
 * Never throws: a record that cannot be written never fails the call.
 *
 * @param call - The call, its run and the level it was decided at.
 * @returns The stored event, or `undefined` when there is no trail or the write failed.
 */
export function recordBackgroundToolCall(call: BackgroundToolCall): AuditEvent | undefined {
  try {
    const accounts = auditTrail()?.accounts;
    if (!accounts) return undefined;
    const { level, marks } = call.frozen;
    return recordAudit({
      actor: call.agentHome
        ? accounts.agentAtHome(call.agentHome)
        : accounts.agent(call.agentId, 'An agent'),
      source: {
        surface: 'runtime-tool',
        runtime: call.runtime,
        sessionId: call.run.sessionId,
        turnId: call.run.id,
        ...computerOf(call.run.ownerEpoch),
      },
      action: BACKGROUND_TOOL_ACTION,
      operation: 'execute',
      target: { type: 'tool', id: call.tool, name: call.tool },
      outcome: call.outcome,
      links: { causedBy: `helper:${call.backgroundWorkId}`, refs: [runReference(call.run.id)] },
      reason: `Started by ${originWords(call.run.origin)}; level ${level.reach}, asks ${level.asks}${
        level.auto ? ' (Auto)' : ''
      }; marks: ${marksWords(marks)}.`,
      summary: `${call.outcome === 'ok' ? 'Used' : 'Tried'} ${call.tool} (in a helper, after its turn ended)`,
    });
  } catch (error) {
    logger.warn('[tools-port] could not record a background call', {
      runId: call.run.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * The audit observer that counts each background call on its run as its
 * record lands. Hand it to the audit log's `observe`. Any other record is
 * ignored; a record before the run record is installed counts nowhere.
 */
export function countBackgroundCallsInto(): (event: AuditEvent) => void {
  return (event) => {
    if (event.action !== BACKGROUND_TOOL_ACTION) return;
    const runId = event.source.turnId;
    const store = getRunRecord()?.store;
    if (runId === undefined || !store) return;
    if (!createRunTurnLevels(store).countBackgroundCall(runId, event.at)) {
      logger.warn('[tools-port] a background call’s record names a run with no frozen level', {
        runId,
      });
    }
  };
}

/** One DorkOS tool call a helper made while its run's turn was still running. */
export interface LiveHelperToolCall {
  /** The live run it was decided as. */
  readonly run: Pick<TurnRun, 'id' | 'sessionId' | 'ownerEpoch'>;
  /** The helper's id, as Claude Code's hook named it (registered or not). */
  readonly helperId: string;
  /** The tool's listed name. */
  readonly tool: string;
  /** The runtime the run runs on. */
  readonly runtime: string;
  /** The agent's home folder, to name it as the team does; else its mesh id names it. */
  readonly agentHome?: string;
  /** The agent's mesh id. */
  readonly agentId: string;
  /** How it came out. */
  readonly outcome: 'ok' | 'failed';
}

/**
 * Record a live run's helper call in the audit log, naming the helper
 * (`links.causedBy: helper:<id>`, as a helper's other tool calls are), tied to
 * the run. Not background metering: the run's turn was still running. Never throws.
 *
 * @param call - The call and the run it was decided as.
 */
export function recordLiveHelperToolCall(call: LiveHelperToolCall): AuditEvent | undefined {
  try {
    const accounts = auditTrail()?.accounts;
    if (!accounts) return undefined;
    return recordAudit({
      actor: call.agentHome
        ? accounts.agentAtHome(call.agentHome)
        : accounts.agent(call.agentId, 'An agent'),
      source: {
        surface: 'runtime-tool',
        runtime: call.runtime,
        sessionId: call.run.sessionId,
        turnId: call.run.id,
        ...computerOf(call.run.ownerEpoch),
      },
      action: LIVE_HELPER_TOOL_ACTION,
      operation: 'execute',
      target: { type: 'tool', id: call.tool, name: call.tool },
      outcome: call.outcome,
      links: { causedBy: `helper:${call.helperId}`, refs: [runReference(call.run.id)] },
      summary: `${call.outcome === 'ok' ? 'Used' : 'Tried'} ${call.tool} (in a helper)`,
    });
  } catch (error) {
    logger.warn('[tools-port] could not record a helper call', {
      runId: call.run.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}
