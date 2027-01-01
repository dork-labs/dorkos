/** Runtime-neutral turn ports shared by immediate and recovered dispatches. */
import type {
  AgentRuntime,
  InterruptReceipt,
  MessageOpts,
  TurnStarter,
} from '@dorkos/shared/agent-runtime';
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
import { wordsGoAsTyped } from '@dorkos/shared/message-words';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { tapEachEvent } from '../turn-stream/tap-each-event.js';
import { holdRunStopper, runEventTeller } from '../turn-port/run-events.js';
import { meterRunUsage, noteHolds, type RunUsageMeter } from '../turn-port/usage/run-usage.js';
import type { StreamEnd } from '../../../lib/telemetry-events/turn-usage-fold.js';
import { reportBackgroundWork } from '../turn-port/background-work.js';
import { holdLiveRun } from '../turn-port/live-runs.js';
import { installedCommandHeld, wordsNeverSent } from '../launch/turn-not-started.js';
import { stopCaughtAStart } from './state.js';
import { rekeyProjector } from '../session-state-projector.js';
import type { TriggerTurnDeps } from '../trigger-turn.js';
import type { TriggerCommandIntentDeps } from '../trigger-command-intent.js';
import {
  packageCommandTurn,
  prepareQueuedPackageCommand,
} from '../package-commands/package-command-turn.js';

/**
 * Interrupt a chat's runtime for a Stop. With nothing in the runtime yet, a turn
 * the Stop caught before its words went out still counts as stopped.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param runtime - The chat's runtime.
 */
export async function interruptChatOrStart(
  sessionId: string,
  runtime: Pick<AgentRuntime, 'type' | 'interruptQuery'>
): Promise<InterruptReceipt> {
  const answer = await runtime.interruptQuery(sessionId);
  return answer.outcome === 'not-running' && stopCaughtAStart(sessionId)
    ? { outcome: 'acked', runtime: runtime.type }
    : answer;
}

/**
 * A send with how its words are read, decided here from who sent it: the last step before the
 * registry's seam adds the marks of the chat and the agent, which say nothing of the sender.
 */
function withWordsRead<T extends MessageOpts>(opts: T): T {
  return { ...opts, asTyped: wordsGoAsTyped(opts) || undefined };
}

/**
 * Build the runtime-neutral port `triggerTurn` needs from a resolved runtime.
 * @param runtime - The resolved runtime
 */
export function turnDeps(runtime: AgentRuntime): TriggerTurnDeps {
  return {
    type: runtime.type,
    acquireLock: (sid, cid, lifecycle, token) => runtime.acquireLock(sid, cid, lifecycle, token),
    releaseLock: (sid, cid, token) => runtime.releaseLock(sid, cid, token),
    sendMessage: (sid, text, opts) => {
      const sent = withWordsRead(opts);
      if (!opts.packageCommand) return runtime.sendMessage(sid, text, sent);
      // An installed command runs only for a sender whose words go as typed.
      if (!sent.asTyped) return installedCommandHeld(sid);
      // A runtime refuses an installed command by throwing; the chat reads it as a line.
      return packageCommandTurn(sid, runtime.sendMessage(sid, text, sent));
    },
    preparePackageCommand: (sid, text, cwd, choice) =>
      prepareQueuedPackageCommand(runtime, sid, text, cwd, choice),
    // Omitted rather than stubbed when the runtime cannot strand a turn: the
    // absence is what `triggerTurn` reads as "nothing to settle", and a stub
    // answering `false` would only hide which runtimes have the exposure.
    ...(runtime.settleOpenTurn !== undefined
      ? { settleOpenTurn: (sid: string) => runtime.settleOpenTurn!(sid) }
      : {}),
    interruptQuery: (sid) => runtime.interruptQuery(sid),
    // Omitted for the same reason as `settleOpenTurn`: a runtime with no
    // helpers has no answer to give.
    ...(runtime.isHelperWorking !== undefined
      ? { isHelperWorking: (sid: string) => runtime.isHelperWorking!(sid) }
      : {}),
    ...(runtime.liveHelperIds !== undefined
      ? { liveHelperIds: (sid: string) => runtime.liveHelperIds!(sid) }
      : {}),
    getInternalSessionId: (sid) => runtime.getInternalSessionId(sid),
    rekeyProjector: (oldId, newId) => rekeyProjector(oldId, newId),
    getCapabilities: () => runtime.getCapabilities(),
    answersDispatchHold: runtime.switchWhenReady !== undefined,
  };
}

/**
 * A scheduled task's own turn options (T12): it runs at the level its schedule
 * stores, whatever its chat holds, with the rules a person approved for that
 * task alone, and its context is recorded as a task's. The task's chat is its
 * own, so this per-turn level outranks nothing a person set.
 */
export interface TaskTurnOptions {
  permissionMode: PermissionModeId;
  approvedAllow?: readonly string[];
}

/**
 * A relay delivery's own turn options (T13): the level the binding that
 * carried the message grants, sent with every turn as the relay always sent
 * it, so a chat it opens is born at that level and the turn is never raised to
 * its agent's. A message started the turn, not a person watching, so an
 * approval card never holds it.
 */
export interface RelayTurnOptions {
  /** The level the binding grants, else `default`; sent with every turn. */
  permissionMode: PermissionModeId;
  /** Who the turn shows as started by; display only. */
  starter?: TurnStarter;
}

/** What a run's own turn options add to one send. */
function sendOptionsOf(
  opts: Parameters<TriggerTurnDeps['sendMessage']>[2],
  task: TaskTurnOptions | undefined,
  relay: RelayTurnOptions | undefined
): Parameters<TriggerTurnDeps['sendMessage']>[2] {
  if (task) {
    return {
      ...opts,
      contextPlace: 'task',
      permissionMode: task.permissionMode,
      ...(task.approvedAllow?.length ? { taskApprovedAllow: task.approvedAllow } : {}),
    };
  }
  if (relay) {
    return {
      ...opts,
      permissionMode: relay.permissionMode,
      unattendedApprovals: true,
      ...(relay.starter ? { turnStarter: relay.starter } : {}),
    };
  }
  return opts;
}

/** A send the paused-agent hold refused, or a turn it cut. */
function isPausedRefusal(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === AGENT_PAUSED_CODE;
}

/**
 * Meter one send's turn (`turn-port/usage/run-usage.ts`): every event is folded,
 * and its usage is told once the stream ends, unless no turn ran.
 */
async function* metered(
  meter: RunUsageMeter,
  events: AsyncIterable<StreamEvent>
): AsyncGenerator<StreamEvent> {
  let end: StreamEnd = 'abandoned';
  try {
    yield* tapEachEvent(events, (event) => {
      if (!event) return;
      meter.see(event);
      // Stopped before its words went out: no turn ran.
      if (wordsNeverSent(event)) meter.noteHeld();
    });
    end = 'finished';
  } catch (err) {
    end = 'threw';
    if (isPausedRefusal(err)) {
      // Refused before it began, no turn ran; cut by a pause mid-turn, it was stopped.
      if (meter.sawEvent) {
        meter.noteCutByPause();
        end = 'abandoned';
      } else meter.noteHeld();
    }
    throw err;
  } finally {
    meter.end(end);
  }
}

/**
 * A command intent's turn (a `/compact`), metered as a message's is (DOR-5696):
 * one nameless `agent_turn_completed` through the same consent and allowance.
 * The meter names the intent's run (the port's, W9, or the one the dispatcher
 * accepted for it), so the turn usage ledger gets that run's row, as a
 * message's run does.
 *
 * @param runtime - The runtime that runs the intent.
 * @param runId - The intent's run, when it has one.
 */
export function commandIntentTurns(
  runtime: AgentRuntime,
  runId?: string
): Pick<TriggerCommandIntentDeps, 'executeCommandIntent' | 'interruptQuery'> {
  /** The meter of the intent in flight, by session. */
  const meters = new Map<string, RunUsageMeter>();
  return {
    executeCommandIntent(sid, intent, opts) {
      const meter = meterRunUsage({
        runId,
        runtime: runtime.type,
        costIsRunningTotal: () => runtime.getCapabilities().costUsdIsRunningTotal === true,
      });
      // Called now, so a runtime that refuses at once still refuses the request, not the stream.
      // The run's id rides the send, as a message's does, so the turn holds its rules object.
      const sent = opts && withWordsRead(opts);
      const events = runtime.executeCommandIntent(
        sid,
        intent,
        runId !== undefined ? { ...sent, runId } : sent
      );
      meters.set(sid, meter);
      return (async function* () {
        try {
          yield* metered(meter, events);
        } finally {
          if (meters.get(sid) === meter) meters.delete(sid);
        }
      })();
    },
    // The stall guard's interrupt; a person's Stop reaches the runtime directly, and the
    // turn's own interrupted ending counts it as stopped.
    interruptQuery(sid) {
      meters.get(sid)?.noteStop();
      return runtime.interruptQuery(sid);
    },
  };
}

/**
 * The port for one launch's turn (spec `turns-survive-restarts` §3.1): its
 * usage is metered (DOR-5015); a turn-port run's watchers hear every event
 * the runtime sends, and the run's turn can be stopped by its id while it
 * does (`turn-port/run-events.ts`); its chat's in-process tool calls name the
 * run while it runs (`turn-port/live-runs.ts`); a scheduled task's turn carries its own
 * level and rules, and a relay delivery's its own level.
 *
 * @param deps - The port {@link turnDeps} built.
 * @param runId - The run, when the turn port started it.
 * @param turn - A scheduled task's or a relay delivery's own options.
 */
export function withRunTurn(
  deps: TriggerTurnDeps,
  runId: string | undefined,
  turn: { taskTurn?: TaskTurnOptions; relayTurn?: RelayTurnOptions }
): TriggerTurnDeps {
  const { taskTurn: task, relayTurn: relay } = turn;
  const tell = runId === undefined ? undefined : runEventTeller(runId);
  /** The meter of the turn in flight, by session: a session sends one turn at a time. */
  const meters = new Map<string, RunUsageMeter>();
  return {
    ...deps,
    interruptQuery(sid) {
      meters.get(sid)?.noteStop();
      return deps.interruptQuery(sid);
    },
    sendMessage(sid, text, opts) {
      const meter = meterRunUsage({
        runId,
        runtime: deps.type ?? 'unknown',
        costIsRunningTotal: () => deps.getCapabilities().costUsdIsRunningTotal === true,
      });
      meters.set(sid, meter);
      const forget = () => {
        if (meters.get(sid) === meter) meters.delete(sid);
      };
      // The run record's id rides the send, so the turn's rules object binds to it (C16).
      const own = runId === undefined ? opts : { ...opts, runId };
      const sent = deps.sendMessage(sid, text, noteHolds(sendOptionsOf(own, task, relay), meter));
      if (!tell || runId === undefined) {
        return (async function* () {
          try {
            yield* metered(meter, sent);
          } finally {
            forget();
          }
        })();
      }
      const run = runId;
      const runtime = deps.type;
      const letGo = holdRunStopper(
        run,
        () => {
          meter.noteStop();
          // This is the door the app's Stop comes through, so it answers for a starting turn too.
          return interruptChatOrStart(sid, {
            type: runtime ?? 'unknown',
            interruptQuery: deps.interruptQuery,
          });
        },
        () => sid
      );
      return (async function* () {
        // While the turn runs, its chat's in-process tool calls name this run (C11-2b).
        let notLive: (() => void) | undefined;
        try {
          notLive = holdLiveRun(sid, run);
          yield* metered(
            meter,
            tapEachEvent(sent, (event) => {
              if (!event) return;
              tell(event);
              // A turn whose runtime has no name has no actor to check, so it registers nothing.
              if (runtime !== undefined) reportBackgroundWork(run, runtime, event);
            })
          );
        } finally {
          notLive?.();
          letGo();
          forget();
        }
      })();
    },
  };
}
