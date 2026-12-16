/**
 * Which run each chat's turn is right now, in this process (spec
 * `computer-side-starts-alone` §5.1, C11-2b).
 *
 * Claude Code's DorkOS tools run in this process, on a query a warm process
 * keeps across turns, so the run a tool call belongs to cannot be fixed when
 * the tool server is built: startup reads it here at the moment of each call.
 * Every turn starter that has a run (the dispatcher's send in
 * `message-dispatcher/turn-deps.ts`, an agent's own turn in
 * `runtime-turns/runtime-turn.ts`) holds its chat's entry for as long as the
 * turn runs, in a `try`/`finally`, and lets go only of the entry it set. So a
 * turn that throws leaves nothing behind, and an earlier turn ending never
 * clears a later one's entry.
 *
 * Kept under the chat's queue key (`queueKeyOf`), the id the run record keeps
 * the run under, and moved with the projector on the canonical rename
 * (ADR-0267), so a call made after a first-turn rename still finds its run. A
 * chat with no entry has no live run here: its call names no run, never an old
 * one.
 *
 * Read per call, the entry names the turn running when the call is made. A
 * background helper an earlier turn started, calling during a later turn, is
 * therefore judged at the later run: inherent to a per-call read.
 *
 * **The ended-run marker (C11-3, Security's S1 on C11-2b).** When a turn lets go
 * of its entry, the entry is not deleted: it becomes a marker naming the run
 * that ended, until the chat's next turn overwrites it. A call that finds only
 * a marker names that ended run and goes through the tools port, which refuses
 * it unless it is registered background work of that run inside every
 * condition; it never goes straight to the registry. The marker is in memory:
 * after a restart a call finds neither a live run nor a marker, and is refused.
 * Markers are bounded, the oldest dropped first; a dropped marker reads like a
 * restart, so its call is refused too.
 *
 * @module services/session/turn-port/live-runs
 */
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { onProjectorRekey } from '../session-state-projector.js';

/** One turn's hold on its chat's entry, or the marker it left when it ended. */
interface LiveRun {
  readonly runId: string;
  /** Whether the turn has let go: the entry is then only a marker of the run that ended. */
  readonly ended: boolean;
  /** When the turn took the entry (`performance.now()`): a helper spawned before it is older. */
  readonly heldAt: number;
  /** The key it is kept under now; moves on a rename. */
  key: string;
}

/** The run a chat's entry names, and whether its turn is still running. */
export interface ChatTurnRun {
  /** The run. */
  readonly runId: string;
  /** True when the turn ended and only its marker is left. */
  readonly ended: boolean;
  /** When the turn took the entry (`performance.now()`). */
  readonly heldAt: number;
}

/** The most entries kept; past this the oldest marker goes first, never a running turn's entry. */
const MAX_ENTRIES = 10_000;

/** Each chat's live run or ended-run marker, by queue key, oldest first. */
const live = new Map<string, LiveRun>();

/** Drop the oldest markers past the bound. */
function dropOldMarkers(): void {
  for (const [key, entry] of live) {
    if (live.size <= MAX_ENTRIES) return;
    if (entry.ended) live.delete(key);
  }
}

/**
 * Hold a chat's entry for one turn's run, until the returned function is called.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param runId - The turn's run.
 * @returns Lets go of this entry, only while it is still the chat's, leaving the run's marker.
 */
export function holdLiveRun(sessionId: string, runId: string): () => void {
  const entry: LiveRun = {
    runId,
    ended: false,
    heldAt: performance.now(),
    key: queueKeyOf(sessionId),
  };
  // Newest last, so the bound drops the oldest markers first.
  live.delete(entry.key);
  live.set(entry.key, entry);
  dropOldMarkers();
  return () => {
    if (live.get(entry.key) !== entry) return;
    live.delete(entry.key);
    live.set(entry.key, { runId, ended: true, heldAt: entry.heldAt, key: entry.key });
  };
}

/**
 * The run a chat's turn is running now in this process, or none.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @internal Exported for testing.
 */
export function liveRunOf(sessionId: string): string | undefined {
  const entry = live.get(queueKeyOf(sessionId));
  return entry && !entry.ended ? entry.runId : undefined;
}

/**
 * The run a chat's entry names: the turn running now, or the marker of the
 * turn that ended last. `undefined` when this process holds neither (no turn
 * yet since it started, or a marker past the bound).
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatTurnRunOf(sessionId: string): ChatTurnRun | undefined {
  const entry = live.get(queueKeyOf(sessionId));
  return entry ? { runId: entry.runId, ended: entry.ended, heldAt: entry.heldAt } : undefined;
}

/** Follow a chat's rename, as the projector does. */
function rekeyLiveRun(fromId: string, toId: string): void {
  const entry = live.get(fromId);
  if (!entry) return;
  live.delete(fromId);
  entry.key = toId;
  live.set(toId, entry);
}

onProjectorRekey(rekeyLiveRun);

/**
 * Forget every entry.
 *
 * @internal Exported for testing only.
 */
export function forgetLiveRuns(): void {
  live.clear();
}
