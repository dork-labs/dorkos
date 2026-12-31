/**
 * Which chat gives up its program when every one is held and none is idle: one
 * holding for nothing but background shells and session timers (DOR-2065,
 * DOR-2717). Either can run for ever (a dev server, a `/loop`), so a pool full of
 * them must not lock every other chat out.
 *
 * A chat with a job in the load gate is spared at first: closing it kills the
 * job, which then queues again at the back of a line that can be hours long. It
 * is spared for a bounded time, twice over. A launch that has waited
 * {@link SESSIONS.GATE_JOB_SPARED_MS} (a person's: the shorter
 * {@link SESSIONS.GATE_JOB_SPARED_FROM_PERSON_MS}) takes the one whose job joined
 * the line last, which loses the least; and a chat past the four-hour
 * background-work ceiling is given up by the ordinary reap.
 *
 * @module services/runtimes/claude-code/sessions/slot-wait/last-resort
 */
import { SESSIONS } from '../../../../../config/constants.js';

/** A chat the last resort may choose, and when its gate job joined the line. */
export interface LastResortCandidate {
  /** The chat, by its resolved key. */
  sessionId: string;
  /** See `gateJobJoinedAt` (`gate-jobs.ts`): `undefined` when it has no job there. */
  gateJobJoinedAt: number | undefined;
}

/**
 * The chats a launch may close now, in the order to try them.
 *
 * @param candidates - Chats holding only shells or timers, least recently used first
 * @param asking - How long the launch has waited, and whether a person waits on it
 */
export function lastResortOrder(
  candidates: readonly LastResortCandidate[],
  asking: { waitedMs: number; forPerson: boolean }
): string[] {
  const free = candidates.filter((one) => one.gateJobJoinedAt === undefined);
  const spared = candidates.filter((one) => one.gateJobJoinedAt !== undefined);
  const sparedFor = asking.forPerson
    ? SESSIONS.GATE_JOB_SPARED_FROM_PERSON_MS
    : SESSIONS.GATE_JOB_SPARED_MS;
  if (asking.waitedMs >= sparedFor) {
    // Last to join first; a running job, at 0, goes last of all.
    free.push(...spared.sort((a, b) => b.gateJobJoinedAt! - a.gateJobJoinedAt!));
  }
  return free.map((one) => one.sessionId);
}
