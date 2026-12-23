/**
 * Session-record upkeep, shared with the idle sweep (DOR-5754).
 *
 * A record is bookkeeping, not a scarce resource, so it is cleaned up and never
 * capped (ADR 261223-012246). Above a soft size, idle records are cleared least
 * recently used first. A busy record is never cleared and never refused: what
 * bounds busy records is the two real limits, agent chats at once and warm
 * processes, plus what people are typing. With Warm agents off, room turns and
 * a person's own turns run outside the warm limit; a follow-up to DOR-5754
 * puts them behind it (ADR 261223-012246). When busy records grow far past the
 * warm ceiling anyway, that is a likely leak: it is logged and reported, and the
 * chat still starts.
 *
 * @module services/runtimes/claude-code/sessions/records/capacity
 */
import type { ProcessCapacity } from '@dorkos/shared/running-chats';
import type { AgentSession } from '../../agent-types.js';
import { SESSIONS } from '../../../../../config/constants.js';
import { logger } from '../../../../../lib/logger.js';

export interface SessionRecordPolicy {
  /** Work outside the record: opening turns, projectors, locks and background work. */
  isHoldingWork?: (id: string) => boolean;
  /** Give back resources for every alias before a reclaimed record is reused. */
  onEvict?: (ids: string[]) => void;
  /**
   * The warm-process ceiling in force (`runtimes.claudeCode.maxWarmProcesses`,
   * or sized to memory). The soft size and the leak alarm follow it.
   */
  warmCeiling?: () => number;
  /** Where the ceiling came from, for the report. */
  warmCeilingSource?: () => ProcessCapacity['sizedBy'];
  /** How many claude-code processes exist or are booting right now. */
  liveProcesses?: () => number;
}

/** Every alias is checked before retirement, and forgotten together. */
function idsOf(id: string, session: AgentSession, index: Map<string, string>): string[] {
  return [
    ...new Set([
      id,
      session.sdkSessionId,
      ...[...index].filter(([, key]) => key === id).map(([alias]) => alias),
    ]),
  ];
}

function busy(
  id: string,
  session: AgentSession,
  index: Map<string, string>,
  policy: SessionRecordPolicy
): boolean {
  return (
    session.activeQuery !== undefined ||
    session.pendingInteractions.size > 0 ||
    idsOf(id, session, index).some((alias) => policy.isHoldingWork?.(alias) === true)
  );
}

/**
 * The record count above which idle records are cleared, and past which busy
 * records raise the leak alarm: {@link SESSIONS.RECORDS_PER_WARM_PROCESS} times
 * the warm ceiling (at least {@link SESSIONS.MIN_WARM_SESSIONS}). Never a
 * bare number, so it follows the machine and the person's setting.
 *
 * @param policy - Where the warm ceiling is read from
 */
export function recordSoftSize(policy: SessionRecordPolicy): number {
  // Never below the smallest automatic ceiling, so a person who pins one or
  // two warm processes does not also lose their idle chats' records.
  const ceiling = Math.max(policy.warmCeiling?.() ?? 0, SESSIONS.MIN_WARM_SESSIONS);
  return SESSIONS.RECORDS_PER_WARM_PROCESS * ceiling;
}

/** Remove one record and all its index aliases. Never touches durable settings or transcripts. */
export function forgetSessionRecord(
  sessions: Map<string, AgentSession>,
  index: Map<string, string>,
  id: string
): string[] {
  const session = sessions.get(id);
  if (!session) return [];
  const ids = idsOf(id, session, index);
  for (const interaction of session.pendingInteractions.values()) clearTimeout(interaction.timeout);
  for (const [alias, key] of index) if (key === id) index.delete(alias);
  sessions.delete(id);
  return ids;
}

/** The soft size last alarmed at, so the alarm is logged once per crossing. */
let alarmedAt: number | undefined;

/**
 * Make room for one more record. Clears the least recently used idle record
 * when the table is at its soft size; when every record is busy it clears
 * nothing, says so once as a likely leak, and lets the caller insert anyway.
 * Never throws.
 *
 * No await between selection, eviction and the caller's insert, so two starts
 * cannot both take the one idle record they saw. A brand-new record is
 * idle until its turn opens, so between insert and `activeQuery` only the
 * caller's turn lock (`isHoldingWork`) keeps it from being cleared by the next
 * start. Every path that creates a record must take the session's lock first,
 * as `trigger-turn` and `session_start` do. Message staging
 * (`deliverIntoTurn`) skips the lock, which is safe only because it targets a
 * chat that already exists.
 */
export function reclaimSessionRecord(
  sessions: Map<string, AgentSession>,
  index: Map<string, string>,
  policy: SessionRecordPolicy
): void {
  const softSize = recordSoftSize(policy);
  if (sessions.size < softSize) {
    alarmedAt = undefined;
    return;
  }
  let oldest: [string, AgentSession] | undefined;
  for (const entry of sessions) {
    if (busy(entry[0], entry[1], index, policy)) continue;
    if (!oldest || entry[1].lastActivity < oldest[1].lastActivity) oldest = entry;
  }
  if (oldest) {
    const retired = forgetSessionRecord(sessions, index, oldest[0]);
    policy.onEvict?.(retired);
    return;
  }
  if (alarmedAt === softSize) return;
  alarmedAt = softSize;
  logger.warn('[session-records] every record is busy past the soft size; likely a leak', {
    records: sessions.size,
    softSize,
    warmCeiling: policy.warmCeiling?.(),
  });
}

/**
 * The warm-process limit as the running-chats read and Control Center report
 * it, with the record count and its leak alarm beside it.
 */
export function processCapacity(
  sessions: Map<string, AgentSession>,
  index: Map<string, string>,
  policy: SessionRecordPolicy
): Omit<ProcessCapacity, 'runtime'> {
  const busyRecords = [...sessions].filter(([id, session]) =>
    busy(id, session, index, policy)
  ).length;
  const alarmAt = recordSoftSize(policy);
  return {
    used: policy.liveProcesses?.() ?? 0,
    size: policy.warmCeiling?.() ?? SESSIONS.MIN_WARM_SESSIONS,
    sizedBy: policy.warmCeilingSource?.() ?? 'memory',
    setting: 'runtimes.claudeCode.maxWarmProcesses',
    records: sessions.size,
    busyRecords,
    recordAlarmAt: alarmAt,
    likelyLeak: busyRecords >= alarmAt,
  };
}
