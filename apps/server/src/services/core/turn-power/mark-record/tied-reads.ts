/**
 * A runtime's own read, marked as the space judges it (C23b part 3, Security's ruling A): a read of a
 * room's posted file stands for its post's sources (spec `fewer-asks` §8.2.1,
 * {@link roomFileReadSources}), which only the space can look up. The computer reports the read
 * before the tool runs and says when the call ended.
 *
 * The file could change between the check and the read, so it is checked again when the call ends,
 * and the read is marked as a room attachment's if it changed. A read with no call id could not be
 * found again, so it is never tied.
 *
 * @module services/core/turn-power/mark-record/tied-reads
 */
import { addEverOutside, firstIdOf } from '../chat-outside-words.js';
import type { ReadMarkSource } from './mark-source.js';
import { roomFileReadSources } from './own-room-words.js';

/** Marks a chat's running turn (`markRunningTurnOutsider`). */
type Mark = (
  sessionId: string,
  agentPath: string | undefined,
  source: ReadMarkSource,
  options?: { carried?: 'recorded' }
) => void;

/** A tied read of a room's file, waiting for its call to end so the file can be checked again. */
interface TiedRead {
  sessionId: string;
  agentPath: string | undefined;
  /** The read itself, marked if the file changed. */
  source: ReadMarkSource;
  unchanged: () => boolean;
}

/** A bound on reads left waiting by calls that never ended, far above one turn's calls. */
const MAX_TIED_READS = 1_000;

/** Tied reads by the chat's first id, which a rename keeps, and the tool call. */
const tiedReads = new Map<string, TiedRead>();

const keyOf = (sessionId: string, callId: string): string =>
  JSON.stringify([firstIdOf(sessionId), callId]);

/**
 * Mark a turn for one of its runtime's own reads.
 *
 * @param mark - Marks the running turn.
 * @param sessionId - The chat.
 * @param agentPath - The run's agent's home, when it has one.
 * @param read - What was read.
 * @param callId - The tool call, when the computer will say it ended.
 */
export function markRuntimeRead(
  mark: Mark,
  sessionId: string,
  agentPath: string | undefined,
  read: ReadMarkSource,
  callId?: string
): void {
  const tie = roomFileReadSources(read);
  // Without the call's id the file can't be checked again after the read, so the read is not tied.
  const tied = tie.unchanged !== undefined && callId !== undefined;
  if (tied) addEverOutside(sessionId, tie.saved ?? []);
  for (const source of tie.unchanged && !callId ? [read] : tie.sources) {
    if (tied && tie.recorded?.has(source))
      mark(sessionId, agentPath, source, { carried: 'recorded' });
    else mark(sessionId, agentPath, source);
  }
  if (!tie.unchanged || !callId) return;
  const key = keyOf(sessionId, callId);
  tiedReads.delete(key);
  tiedReads.set(key, { sessionId, agentPath, source: read, unchanged: tie.unchanged });
  while (tiedReads.size > MAX_TIED_READS) {
    // The oldest waited longest: mark it now rather than forget it.
    const [oldest, tied] = tiedReads.entries().next().value!;
    tiedReads.delete(oldest);
    mark(tied.sessionId, tied.agentPath, tied.source);
  }
}

/**
 * A call that read a room's file is over: the read itself is marked if the file changed, or cannot
 * be checked. A call that tied nothing does nothing.
 *
 * @param mark - Marks the running turn.
 * @param sessionId - The chat.
 * @param callId - The tool call.
 */
export function endRuntimeRead(mark: Mark, sessionId: string, callId: string): void {
  const key = keyOf(sessionId, callId);
  const tied = tiedReads.get(key);
  if (!tied) return;
  tiedReads.delete(key);
  let same = false;
  try {
    same = tied.unchanged();
  } catch {
    // A check that cannot run counts as a changed file.
  }
  if (!same) mark(sessionId, tied.agentPath, tied.source);
}
