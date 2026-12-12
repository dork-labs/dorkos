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
 * therefore judged at the later run: inherent to a per-call read. Background
 * work gets its own rule in C11 part 3, from the run that registered it.
 *
 * @module services/session/turn-port/live-runs
 */
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { onProjectorRekey } from '../session-state-projector.js';

/** One turn's hold on its chat's entry. */
interface LiveRun {
  readonly runId: string;
  /** The key it is kept under now; moves on a rename. */
  key: string;
}

/** Each chat's live run, by queue key. */
const live = new Map<string, LiveRun>();

/**
 * Hold a chat's entry for one turn's run, until the returned function is called.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param runId - The turn's run.
 * @returns Lets go of this entry, only while it is still the chat's.
 */
export function holdLiveRun(sessionId: string, runId: string): () => void {
  const entry: LiveRun = { runId, key: queueKeyOf(sessionId) };
  live.set(entry.key, entry);
  return () => {
    if (live.get(entry.key) === entry) live.delete(entry.key);
  };
}

/**
 * The run a chat's turn is running now in this process, or none.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function liveRunOf(sessionId: string): string | undefined {
  return live.get(queueKeyOf(sessionId))?.runId;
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
