/**
 * What one run's turn used, measured once at the run level and told twice
 * (DOR-5015): as the `usage` run fact, which the space keeps in its turn usage
 * ledger, and as the nameless `agent_turn_completed` usage event (DOR-5004).
 *
 * The meter is fed where a run's events already pass: a dispatched turn's
 * (`withRunTurn` in `message-dispatcher/turn-deps.ts`) and a turn the runtime
 * opened itself (`runtime-turns/runtime-turn.ts`). A dispatched turn with no
 * run id still sends the telemetry event; it gets no ledger row, because the
 * ledger is keyed by run.
 *
 * The turn never notices it: events pass through untouched, everything is
 * built after the turn's stream has ended, and each output is sent on its own,
 * any throw swallowed and logged here. The ledger does not ask about telemetry
 * consent; the telemetry event's consent is checked at its send.
 *
 * @module services/session/turn-port/usage/run-usage
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { TELEMETRY_RUNTIMES } from '@dorkos/shared/telemetry-product-events';
import {
  keepableTurnModel,
  UsageRunFactSchema,
  type TurnToolKindCounts,
  type UsageRunFact,
} from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../../lib/logger.js';
import { reportAgentTurnCompleted } from '../../../../lib/telemetry-events/product-events.js';
import {
  createTurnUsageFold,
  type RunUsageHarvest,
  type StreamEnd,
} from '../../../../lib/telemetry-events/turn-usage-fold.js';
import { reportRun } from '../../message-dispatcher/run-feed.js';
import { turnFacts } from '../facts.js';

/** One turn's meter. */
export interface RunUsageMeter {
  /** Fold one event. Never throws. */
  see(event: StreamEvent): void;
  /** A stop was asked for this turn. */
  noteStop(): void;
  /** The runtime held the turn back: it never ran, so nothing is told. */
  noteHeld(): void;
  /**
   * A pause cut the turn mid-way: it counts as stopped, but its run goes back
   * in line and runs again under the same id, so the ledger waits for that.
   */
  noteCutByPause(): void;
  /** Whether any event of the turn has been seen yet. */
  readonly sawEvent: boolean;
  /** The turn's stream ended: build and tell both outputs. Never throws. */
  end(end: StreamEnd): void;
}

/** Who ran the turn. */
export interface RunUsageMeterOptions {
  /** The run, when there is one; without it the ledger gets nothing. */
  runId: string | undefined;
  /** The runtime's type. */
  runtime: string;
  /** Whether the runtime's status `costUsd` is a running total; read lazily. */
  costIsRunningTotal: () => boolean;
}

const KNOWN_RUNTIMES: ReadonlySet<string> = new Set(TELEMETRY_RUNTIMES);

/** Whether a tool name is one of DorkOS's own, as the named runtime spells it. */
export type IsDorkosTool = (runtime: string, name: string) => boolean;

/** Set at start-up from the audit trail's own test; until then no tool counts as DorkOS's. */
let isDorkosTool: IsDorkosTool = () => false;

/**
 * Hand the meter the test for DorkOS's own tools (start-up, `core-stores.ts`):
 * it lives on the space side, so it is handed in, as the run agent resolver is.
 *
 * @param test - The test, or `undefined` to forget it.
 */
export function setDorkosToolTest(test: IsDorkosTool | undefined): void {
  isDorkosTool = test ?? (() => false);
}

/**
 * The `usage` fact for a harvest, or `undefined` when the runtime is not one
 * the ledger knows or a number is out of bounds. A model id the ledger may not
 * keep is left out; the turn's numbers still count.
 *
 * @param runId - The run.
 * @param harvest - What the turn used.
 * @internal Exported for testing.
 */
export function usageFactOf(runId: string, harvest: RunUsageHarvest): UsageRunFact | undefined {
  if (!KNOWN_RUNTIMES.has(harvest.runtime)) return undefined;
  const model = keepableTurnModel(harvest.model);
  const byKind: TurnToolKindCounts = { ...harvest.toolCallsByKind };
  const parsed = UsageRunFactSchema.safeParse({
    kind: 'usage',
    runId,
    runtime: harvest.runtime,
    ...(model !== undefined ? { model } : {}),
    ...(harvest.inputTokens !== undefined ? { inputTokens: harvest.inputTokens } : {}),
    ...(harvest.outputTokens !== undefined ? { outputTokens: harvest.outputTokens } : {}),
    ...(harvest.cacheReadTokens !== undefined ? { cacheReadTokens: harvest.cacheReadTokens } : {}),
    ...(harvest.cacheCreationTokens !== undefined
      ? { cacheCreationTokens: harvest.cacheCreationTokens }
      : {}),
    ...(harvest.costUsd !== undefined ? { costUsd: harvest.costUsd } : {}),
    durationMs: Math.round(harvest.durationMs),
    toolCalls: harvest.toolCalls,
    toolCallsByKind: byKind,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Start metering one turn.
 *
 * @param options - The run and the runtime.
 */
export function meterRunUsage(options: RunUsageMeterOptions): RunUsageMeter {
  const { runId, runtime } = options;
  let costIsRunningTotal = false;
  try {
    costIsRunningTotal = options.costIsRunningTotal();
  } catch {
    // Unreadable reads as no, as the telemetry seam always read it.
  }
  const fold = createTurnUsageFold({
    runtime,
    isDorkosTool: (name) => isDorkosTool(runtime, name),
    costIsRunningTotal,
  });
  const startedAt = Date.now();
  let stopRequested = false;
  let held = false;
  let ended = false;
  let sawEvent = false;
  let cutByPause = false;
  // The Stop button, a chat stop, the turn port's stop and a pause each write
  // their request on the run, so that is where a stop from outside is read:
  // only one asked during this turn, never one left from the run's earlier try.
  const since = runStopMark(runId);
  const stopAsked = (): boolean => stopRequested || runRecordsStop(runId, since);
  // Whether a stop was asked by the turn's last `done`: once the turn has
  // finished, a Stop pressed before its run ends does not make it stopped.
  let stopByDone: boolean | undefined;

  return {
    see: (event) => {
      sawEvent = true;
      fold.see(event);
      if (event.type === 'done') stopByDone = stopAsked();
      else if (fold.open) stopByDone = undefined;
    },
    noteStop: () => void (stopRequested = true),
    noteHeld: () => void (held = true),
    noteCutByPause: () => {
      stopRequested = true;
      cutByPause = true;
    },
    get sawEvent() {
      return sawEvent;
    },
    end(end) {
      if (ended || held) return;
      ended = true;
      let harvest: RunUsageHarvest;
      try {
        harvest = fold.harvest(end, Date.now() - startedAt, stopByDone ?? stopAsked());
      } catch (err) {
        logger.warn('[run-usage] could not read a turn’s usage', { runId, runtime, ...why(err) });
        return;
      }
      if (runId !== undefined && !cutByPause) {
        try {
          const fact = usageFactOf(runId, harvest);
          if (fact) reportRun(fact);
        } catch (err) {
          logger.warn('[run-usage] the usage fact was not sent', { runId, ...why(err) });
        }
      }
      try {
        reportAgentTurnCompleted(harvest);
      } catch {
        // Telemetry never fails the turn it counts.
      }
    },
  };
}

/**
 * Pass a send's hold handshake through, noting when the runtime held the turn
 * back, or it was dropped before its words went out: neither turn ever ran.
 *
 * @param opts - The send's options.
 * @param meter - The turn's meter.
 */
export function noteHolds(opts: MessageOpts, meter: RunUsageMeter): MessageOpts {
  const handshake = opts.dispatchHold;
  if (handshake === undefined) return opts;
  return {
    ...opts,
    dispatchHold: {
      ...handshake,
      proceed: () => {
        const going = handshake.proceed();
        going?.catch(() => meter.noteHeld());
        return going;
      },
      hold: (waitingOn) => {
        const isHeld = handshake.hold(waitingOn);
        if (isHeld) meter.noteHeld();
        return isHeld;
      },
    },
  };
}

/**
 * Whether the run records a Stop asked after `since`; a read that fails reads
 * as no, with a warning.
 */
function runRecordsStop(runId: string | undefined, since: number): boolean {
  if (runId === undefined) return false;
  try {
    return turnFacts()?.dispatcher.anyStopAsked(runId, since) === true;
  } catch (err) {
    logger.warn('[run-usage] could not read whether a Stop was asked', { runId, ...why(err) });
    return false;
  }
}

/** Where the run's stop requests stand as its turn starts; 0 when unknown. */
function runStopMark(runId: string | undefined): number {
  if (runId === undefined) return 0;
  try {
    return turnFacts()?.dispatcher.stopMark(runId) ?? 0;
  } catch (err) {
    logger.warn('[run-usage] could not read the run’s stops', { runId, ...why(err) });
    return 0;
  }
}

/** A throw, for a log line. */
function why(err: unknown): { error: string } {
  return { error: err instanceof Error ? err.message : String(err) };
}
