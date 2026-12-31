/**
 * Whether a chat has a background job in the load gate, so the warm-slot reclaim
 * does not close the chat under it and send the job to the back of the line.
 *
 * A job reaches the line two ways, and each is found its own way:
 *
 * - **`pnpm heavy` and the repo's own scripts** (`scripts/load-gate/turn.ts`)
 *   queue as their own process, so the ticket's pid sits under the chat's
 *   program in the process table. A ticket never names a chat, on purpose.
 * - **DorkOS's own hook** (`tool-gate/load-gate-hook.ts`) queues as this server.
 *   While such a job waits, its turn or its helper is still running, and neither
 *   is ever reclaimed. One sent to the background after its wait is remembered by
 *   its shell (`gated-shells.ts`).
 *
 * @module services/runtimes/claude-code/sessions/slot-wait/gate-jobs
 */
import type { LineJob } from '../../../../core/load-gate/ticket-queue.js';
import type { AgentSession } from '../../agent-types.js';
import { jobsInLine } from '../../tool-gate/load-gate-hook.js';
import { hasGatedShell } from './gated-shells.js';
import { chatPidsOf } from '../processes/chat-processes.js';
import { descendantsOf, systemProcessProbe, type ProcessProbe } from '../warm-process-ledger.js';

/**
 * How long one look at the line and the process table is reused. A reclaim asks
 * about every candidate chat, and a full pool asks again on every change, while
 * each look runs `ps` on the server's event loop.
 */
const LOOK_REUSED_MS = 2_000;

/** A running job, or one whose place cannot be told: the last to give up. */
const PAST_ITS_WAIT = 0;

/** What {@link createGateJobs} reads; tests hand in their own. */
interface GateJobsDeps {
  /** Every job in the load gate's line. */
  lineJobs?: () => LineJob[];
  /** The process table. */
  probe?: Pick<ProcessProbe, 'processTable'>;
  /** The clock a look ages by. */
  now?: () => number;
}

/** One look at the line, and at who started what. */
interface Look {
  at: number;
  jobs: readonly LineJob[];
  table: ReadonlyMap<number, number> | null;
}

/**
 * Build the reader of chats' gate jobs.
 *
 * @param deps - See {@link GateJobsDeps}
 * @returns Asks, for one session and its live background tasks, when the job
 *   that has waited longest joined the line: 0 when one is past its wait,
 *   `undefined` when the chat has none
 * @internal Exported for testing.
 */
export function createGateJobs({
  lineJobs = jobsInLine,
  probe = systemProcessProbe,
  now = Date.now,
}: GateJobsDeps = {}) {
  let last: Look | undefined;
  const look = (): Look => {
    const at = now();
    if (last !== undefined && at - last.at < LOOK_REUSED_MS) return last;
    // This server's own tickets sit above every chat, never under one.
    const jobs = lineJobs().filter((job) => job.pid !== process.pid);
    last = { at, jobs, table: jobs.length > 0 ? probe.processTable() : null };
    return last;
  };
  return (session: AgentSession, liveTaskIds: readonly string[]): number | undefined => {
    if (hasGatedShell(session, liveTaskIds)) return PAST_ITS_WAIT;
    const { jobs, table } = look();
    if (jobs.length === 0) return undefined;
    // `ps` gave no answer, which a loaded computer does: spared, as if it had one.
    // The bound on every spared chat (`last-resort.ts`) covers a wrong guess.
    if (table === null) return PAST_ITS_WAIT;
    const under = new Set(descendantsOf(chatPidsOf(session), table));
    const joined = jobs.filter((job) => under.has(job.pid)).map((job) => job.joinedAt);
    return joined.length > 0 ? Math.min(...joined) : undefined;
  };
}

/** When a chat's oldest gate job joined the line; see {@link createGateJobs}. */
export const gateJobJoinedAt = createGateJobs();
