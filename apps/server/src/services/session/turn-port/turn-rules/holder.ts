/**
 * The computer side's holder of each run's rules object (spec
 * `computer-side-starts-alone` §5.2, gate note §6).
 *
 * The space side builds the object; this side keeps it per (chat, run) and
 * hands it to the runtime that runs the turn. The object is deeply frozen and
 * unsigned on a Mac. A renewal is a new object whose `notAfter` moved and
 * whose `version` did not: `version` rises only when the content (mode, marks
 * or bound) changes, and nothing here changes content. Nothing here lowers a
 * level, clears a mark or adds an allow rule.
 *
 * A run's object outlives its stream while background work runs in its chat
 * (Security's condition C4, spec §5.2 "Must not change"): a helper or shell a
 * turn started keeps calling tools after the stream ends, from the same warm
 * process, and those calls are still decided by a held object. It is let go
 * when the last of that work says it is done, or when the §5.1 deadline after
 * the stream ended passes (`SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS`),
 * whichever is first. A newer
 * run in the same chat holds its own object beside it; neither replaces the
 * other.
 *
 * A chat the runtime renamed mid-turn keeps its objects under the new id too
 * ({@link aliasTurnRules}, condition C5).
 *
 * `paused` can only hold (spec C17, condition 7): it is read from this
 * computer's pause set, which only the space fills, each time the object is
 * handed out. An object the space built with `paused` keeps it; one whose agent
 * the set holds paused reads `paused: true` whatever it was built with, and no
 * renewal or replacement can clear it while the pause is in force.
 *
 * @module services/session/turn-port/turn-rules/holder
 */
import type { StreamEvent } from '@dorkos/shared/types';
import { deepFreeze, type TurnRules } from '@dorkos/shared/turn-rules';
import { SESSIONS } from '../../../../config/constants.js';
import { isHomePausedHere } from '../pause/pause-set.js';

/** How many chats the holder remembers, oldest dropped first. */
const MEMORY = 10_000;

/** One run's object and what keeps it held. */
interface HeldRun {
  rules: TurnRules;
  /** Background work the run started that has not said it is done, by task id. */
  openWork: Set<string>;
  /** When the run's stream ended, as epoch milliseconds; unset while it streams. */
  endedAt?: number;
  /** How long after `endedAt` its background work may still be decided by it. */
  deadlineMs: number;
  /** Whether the runtime still runs work for the chat, as it says once the stream ended. */
  stillWorking?: () => boolean;
  /** Stops the renewal timer. */
  stop: () => void;
}

/** Chat id to its held runs, by run id. */
const chats = new Map<string, Map<string, HeldRun>>();
/** A renamed chat's new id to the id its objects are held under. */
const aliases = new Map<string, string>();

/** The id a chat's objects are held under, following one rename. */
function heldId(sessionId: string): string {
  return aliases.get(sessionId) ?? sessionId;
}

function runsOf(sessionId: string, create: boolean): Map<string, HeldRun> | undefined {
  const id = heldId(sessionId);
  let runs = chats.get(id);
  if (!runs && create) {
    runs = new Map();
    chats.set(id, runs);
    if (chats.size > MEMORY) dropChat(chats.keys().next().value!);
  }
  return runs;
}

function dropChat(id: string): void {
  for (const held of chats.get(id)?.values() ?? []) held.stop();
  chats.delete(id);
}

function dropRun(sessionId: string, runId: string): void {
  const runs = runsOf(sessionId, false);
  const held = runs?.get(runId);
  if (!runs || !held) return;
  held.stop();
  runs.delete(runId);
  if (runs.size === 0) chats.delete(heldId(sessionId));
}

/**
 * Whether an ended run's object has nothing left to decide for: past its deadline, or no work
 * still runs in its chat. Chat-wide, because one warm process runs every run's work, and a tool
 * call from it is read under the chat's latest run, whichever run started the work.
 */
function spent(sessionId: string, held: HeldRun, now: number): boolean {
  if (held.endedAt === undefined) return false;
  if (now >= held.endedAt + held.deadlineMs) return true;
  for (const run of runsOf(sessionId, false)?.values() ?? []) {
    if (run.openWork.size > 0 || stillWorks(run)) return false;
  }
  return true;
}

/** The runtime's own answer, read safely: a probe that throws counts as still working. */
function stillWorks(held: HeldRun): boolean {
  try {
    return held.stillWorking?.() === true;
  } catch {
    return true;
  }
}

/**
 * The rules object of one run in a chat, or `undefined` when none is held for
 * that run (a runtime driven outside the registration seam, a lapsed or spent
 * object). A stale object is dropped. The reader then refuses (fail closed).
 *
 * @param sessionId - The chat the turn runs in, under its sent or renamed id.
 * @param runId - The run record the turn belongs to.
 * @param now - The time to check `notAfter` against, as epoch milliseconds.
 */
export function turnRulesOf(
  sessionId: string,
  runId: string,
  now: number = Date.now()
): TurnRules | undefined {
  const held = runsOf(sessionId, false)?.get(runId);
  if (!held) return undefined;
  if (now >= held.rules.notAfter || spent(sessionId, held, now)) {
    dropRun(sessionId, runId);
    return undefined;
  }
  const { rules } = held;
  const renamed = rules.sessionId !== sessionId;
  const paused = rules.paused !== true && isHomePausedHere(rules.agentId);
  if (!renamed && !paused) return rules;
  return deepFreeze({
    ...structuredClone(rules),
    ...(renamed ? { sessionId } : {}),
    ...(paused ? { paused: true } : {}),
  });
}

/**
 * Keep a live run's object good: every `leaseMs / 5` its `notAfter` moves to
 * `leaseMs` from now, as a new object with the same `version`. It stops once
 * the object is gone, lapsed or spent.
 */
function renewWhileHeld(held: HeldRun, leaseMs: number): () => void {
  const { sessionId, runId } = held.rules as TurnRules & { runId: string };
  const timer = setInterval(
    () => {
      const now = Date.now();
      if (runsOf(sessionId, false)?.get(runId) !== held || now >= held.rules.notAfter) {
        clearInterval(timer);
        return;
      }
      if (spent(sessionId, held, now)) {
        dropRun(sessionId, runId);
        return;
      }
      held.rules = deepFreeze({ ...structuredClone(held.rules), notAfter: now + leaseMs });
    },
    Math.max(1, Math.floor(leaseMs / 5))
  );
  timer.unref?.();
  return () => clearInterval(timer);
}

/** A held run's handle: what its stream reports, and its end. */
export interface TurnRulesHold {
  /** Pass one of the run's events: background work starting or ending is counted. */
  observe(event: StreamEvent): void;
  /**
   * The run's stream ended, however it ended; the object stays while work runs in its chat.
   *
   * @param stillWorking - Asks the runtime whether it still runs work for the chat.
   */
  ended(stillWorking?: () => boolean): void;
}

/** A task id from a background event, when it carries one. */
function taskIdOf(event: StreamEvent): string | undefined {
  const value = (event.data as Record<string, unknown> | undefined)?.taskId;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Note background work ending in a chat, from whichever run's stream says so:
 * a task a turn started may report done in a later turn's stream.
 *
 * @param sessionId - The chat the event was seen in.
 * @param taskId - The task that ended.
 */
function workDone(sessionId: string, taskId: string): void {
  const runs = runsOf(sessionId, false);
  if (!runs) return;
  const now = Date.now();
  for (const held of runs.values()) held.openWork.delete(taskId);
  for (const [runId, held] of [...runs]) if (spent(sessionId, held, now)) dropRun(sessionId, runId);
}

/**
 * Hold a run's object for as long as the run, or work it started, lives:
 * renewed while held, kept past the stream's end while its background work
 * runs, and let go when that work ends or the deadline passes.
 *
 * @param rules - The object the space side built for the send; it must name its run.
 * @param leaseMs - How long one renewal keeps the object good.
 * @param deadlineMs - How long after the stream ends background work may still use it.
 * @returns The run's handle.
 * @throws When the object names no run: a send with no run record holds nothing.
 */
export function holdTurnRulesForRun(
  rules: TurnRules,
  leaseMs: number,
  deadlineMs: number = SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS
): TurnRulesHold {
  const { sessionId, runId } = rules;
  if (runId === undefined) throw new Error('a rules object with no run record is never held');
  dropRun(sessionId, runId);
  const held: HeldRun = {
    rules: deepFreeze(rules),
    openWork: new Set(),
    deadlineMs,
    stop: () => {},
  };
  runsOf(sessionId, true)!.set(runId, held);
  held.stop = renewWhileHeld(held, leaseMs);
  return {
    observe(event) {
      if (event.type !== 'background_task_started' && event.type !== 'background_task_done') return;
      const taskId = taskIdOf(event);
      if (taskId === undefined) return;
      if (event.type === 'background_task_started') held.openWork.add(taskId);
      else workDone(sessionId, taskId);
    },
    ended(stillWorking) {
      if (held.endedAt !== undefined) return;
      held.endedAt = Date.now();
      if (stillWorking) held.stillWorking = stillWorking;
      if (spent(sessionId, held, held.endedAt)) dropRun(sessionId, runId);
    },
  };
}

/**
 * Pass an event seen in a chat outside a held run's stream (a turn the agent
 * started on its own): background work it reports done is counted off every
 * run in the chat that started it.
 *
 * @param sessionId - The chat the event was seen in.
 * @param event - The event.
 */
export function observeChatEvent(sessionId: string, event: StreamEvent): void {
  if (event.type !== 'background_task_done') return;
  const taskId = taskIdOf(event);
  if (taskId !== undefined) workDone(sessionId, taskId);
}

/**
 * Keep every run's object in a chat held while a turn the agent started on
 * its own runs there (condition C3): the warm process that runs it reads the
 * object of the run that launched it, and that run's object must not be let
 * go mid-turn. Counted as that run's background work, so the deadline still
 * bounds it.
 *
 * @param sessionId - The chat the agent's turn runs in.
 * @param turnRunId - The agent's turn's own run record.
 * @returns Lets go once the agent's turn ends.
 */
export function holdChatRulesWhile(sessionId: string, turnRunId: string): () => void {
  const key = `runtime-turn:${turnRunId}`;
  for (const held of runsOf(sessionId, false)?.values() ?? []) held.openWork.add(key);
  return () => workDone(sessionId, key);
}

/**
 * Carry a chat's objects to the id a runtime renamed it to (condition C5): a
 * read under either id finds them, as the same objects.
 *
 * @param from - The id the turn was sent under.
 * @param to - The id the runtime renamed it to.
 */
export function aliasTurnRules(from: string, to: string): void {
  if (from === to) return;
  const target = heldId(from);
  if (target === to) return;
  aliases.delete(to);
  aliases.set(to, target);
  if (aliases.size > MEMORY) aliases.delete(aliases.keys().next().value!);
}

/**
 * Drop everything held. Test-only seam.
 *
 * @internal Exported for testing.
 */
export function resetTurnRules(): void {
  for (const id of [...chats.keys()]) dropChat(id);
  aliases.clear();
}
