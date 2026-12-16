/**
 * The production {@link OpenWorkReader} (DOR-3674): which lanes an agent started, and when its
 * chats last ran.
 *
 * - **Lanes** are the chats a `session_start` from one of the agent's chats opened, read from
 *   `session_started_by` (kind `chat`) over the last {@link LANE_OPEN_MS}, matched to the agent
 *   by the starting chat's agent (`session-agent`'s answer, so a chat started with only its
 *   agent's folder counts, DOR-5038). Older ones are no longer counted as its open work.
 * - **Activity** is read from the run record (spec `turns-survive-restarts` §3.4.1): a chat is
 *   running while it has a live run that has started, and was active at the last run change
 *   `watch` told. Runs are grouped under their agent for display (`runAgentForDisplay`), so a
 *   chat in a worktree or subfolder of the agent's home counts as the folder lookup counted it.
 *   The last-change times are kept in memory: a restart forgets them, so "since" then counts
 *   from when this process started watching, never from earlier than it can show.
 *
 * @module services/heartbeats/gatherers/open-work-reader
 */
import { and, desc, eq, gte } from 'drizzle-orm';
import { sessionStartedBy, type Db } from '@dorkos/db';
import { sessionAgentById } from '../../core/agent-identity/session-agent.js';
import { runAgentForDisplay } from '@dorkos/shared/run-schemas';
import type { RunStatus } from '@dorkos/shared/turn-port';
import type { SpaceTurnPort, TurnRun } from '../../runs/index.js';
import type { OpenLane, OpenWorkReader } from './open-work.js';

/** How far back a lane still counts as the agent's open work. */
export const LANE_OPEN_MS = 3 * 24 * 60 * 60 * 1000;

/** The most lane rows one beat reads. */
const LANE_ROWS = 200;

/** The most chats whose last activity is kept; the oldest are dropped first. */
const SEEN_LIMIT = 5000;

/** The most starting chats whose agent is kept; the oldest are dropped first. */
const OWNER_LIMIT = 2000;

/** A live run whose turn has begun: the chat is mid-turn. */
const TURN_BEGUN: ReadonlySet<RunStatus> = new Set(['started', 'running']);

/** What the reader needs besides the database. */
export interface OpenWorkReaderDeps {
  /** The space face: its live runs, one chat's runs, and every run change. */
  runs: Pick<SpaceTurnPort, 'liveRuns' | 'list' | 'watch'>;
  /** The chat's agent, or null; `session-agent`'s answer unless a test passes its own. */
  agentPathOf?: (sessionId: string) => Promise<string | null>;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * Build the reader and start watching chat activity.
 *
 * @param db - The database.
 * @param deps - The space face, and how a chat maps to its agent.
 * @returns The reader; the same activity and lanes read computer-wide, for the idle alert
 *   (DOR-3675); and a stop for its run listener.
 */
export function createOpenWorkReader(
  db: Db,
  deps: OpenWorkReaderDeps
): {
  reader: OpenWorkReader;
  computerActivity: () => 'running' | number | undefined;
  recentLaneCount: (at: Date) => number;
  stop: () => void;
} {
  const now = deps.now ?? Date.now;
  const agentPathOf =
    deps.agentPathOf ?? (async (id: string) => (await sessionAgentById(id)) ?? null);
  const startedWatching = now();
  const seen = new Map<string, { at: number; agentId: string | null }>();
  // A starting chat's agent, once known: the heartbeat scan reads lanes every few minutes, and
  // a chat's agent does not change once it resolves. An unknown answer is asked again next time.
  const ownerOf = new Map<string, string>();
  const ownerCached = async (parent: string): Promise<string | null> => {
    const known = ownerOf.get(parent);
    if (known !== undefined) return known;
    const owner = await agentPathOf(parent).catch(() => null);
    if (owner !== null) {
      ownerOf.set(parent, owner);
      if (ownerOf.size > OWNER_LIMIT) ownerOf.delete(ownerOf.keys().next().value!);
    }
    return owner;
  };
  const stop = deps.runs.watch((run: TurnRun) => {
    seen.delete(run.sessionId);
    seen.set(run.sessionId, { at: now(), agentId: runAgentForDisplay(run) });
    if (seen.size > SEEN_LIMIT) seen.delete(seen.keys().next().value!);
  });
  const begun = (): TurnRun[] => deps.runs.liveRuns().filter((run) => TURN_BEGUN.has(run.status));

  const isRunning = (sessionId: string): boolean =>
    deps.runs.list(sessionId).some((run) => TURN_BEGUN.has(run.status));

  const reader: OpenWorkReader = {
    async lanesOf(agent, at) {
      const rows = db
        .select({
          sessionId: sessionStartedBy.sessionId,
          parent: sessionStartedBy.startedBySessionId,
          createdAt: sessionStartedBy.createdAt,
        })
        .from(sessionStartedBy)
        .where(
          and(
            eq(sessionStartedBy.kind, 'chat'),
            gte(sessionStartedBy.createdAt, new Date(at.getTime() - LANE_OPEN_MS).toISOString())
          )
        )
        .orderBy(desc(sessionStartedBy.createdAt))
        .limit(LANE_ROWS)
        .all();
      const owners = new Map<string, string | null>();
      const lanes: OpenLane[] = [];
      for (const row of rows) {
        if (!row.parent) continue;
        if (!owners.has(row.parent)) {
          owners.set(row.parent, await ownerCached(row.parent));
        }
        if (owners.get(row.parent) !== agent.projectPath) continue;
        lanes.push({ sessionId: row.sessionId, startedAt: row.createdAt });
      }
      return lanes;
    },
    isRunning,
    lastActiveAt: (sessionId) => (isRunning(sessionId) ? now() : seen.get(sessionId)?.at),
    agentActivity(agentId, excluding) {
      const running = begun().some(
        (run) => !excluding.has(run.sessionId) && runAgentForDisplay(run) === agentId
      );
      if (running) return 'running';
      let last: number | undefined;
      for (const [sessionId, entry] of seen) {
        if (excluding.has(sessionId) || entry.agentId !== agentId) continue;
        last = last === undefined ? entry.at : Math.max(last, entry.at);
      }
      return last;
    },
    watchingSince: () => startedWatching,
  };
  const computerActivity = (): 'running' | number | undefined => {
    if (begun().length > 0) return 'running';
    let last: number | undefined;
    for (const entry of seen.values())
      last = last === undefined ? entry.at : Math.max(last, entry.at);
    return last;
  };
  const recentLaneCount = (at: Date): number =>
    db
      .select({ sessionId: sessionStartedBy.sessionId })
      .from(sessionStartedBy)
      .where(
        and(
          eq(sessionStartedBy.kind, 'chat'),
          gte(sessionStartedBy.createdAt, new Date(at.getTime() - LANE_OPEN_MS).toISOString())
        )
      )
      .all().length;
  return { reader, computerActivity, recentLaneCount, stop };
}
