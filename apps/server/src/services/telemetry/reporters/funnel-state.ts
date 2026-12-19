/**
 * The usage channel's small local record, `<dorkHome>/telemetry-funnel.json`:
 * which once-only events were already handed to the reporter, how many events
 * each daily allowance (`./usage-allowances`) has counted today, the last
 * version that ran with sharing on, and how that run ended.
 *
 * Read and written synchronously, and always as read-modify-write of the whole
 * record, so the install funnel and the usage reporter can share it in one
 * process without dropping each other's fields. Written atomically. Nothing in
 * it ever leaves the computer.
 *
 * @module services/telemetry/reporters/funnel-state
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

/**
 * File name (under dorkHome) of the record.
 *
 * @internal Exported for testing.
 */
export const FUNNEL_STATE_FILENAME = 'telemetry-funnel.json';

/**
 * How the last run with sharing on ended: still `running` at the next start
 * means it stopped without shutting down.
 */
const RUN_STATES = ['running', 'stopped', 'restarting'] as const;

const FunnelStateSchema = z
  .object({
    firstRunReportedAt: z.string().nullable().default(null),
    lastActiveDay: z.string().nullable().default(null),
    lastSnapshotDay: z.string().nullable().default(null),
    /** The UTC day (`YYYY-MM-DD`) {@link capCount} counts. */
    capDay: z.string().nullable().default(null),
    /** Usage events counted against the daily cap on {@link capDay}. */
    capCount: z.number().int().min(0).default(0),
    /** The UTC day {@link chattyCapCount} counts. */
    chattyCapDay: z.string().nullable().default(null),
    /** `message_sent` and `chat_opened` events counted against their own daily allowance. */
    chattyCapCount: z.number().int().min(0).default(0),
    /** The UTC day {@link rareCapCount} counts. */
    rareCapDay: z.string().nullable().default(null),
    /** Rare product events (agent, room, schedule, connection…) counted against their own daily allowance. */
    rareCapCount: z.number().int().min(0).default(0),
    /** The UTC day {@link restartCapCount} counts. */
    restartCapDay: z.string().nullable().default(null),
    /** `server_restarted` events counted against their own daily allowance. */
    restartCapCount: z.number().int().min(0).default(0),
    /** The UTC day {@link choiceCapCount} counts. */
    choiceCapDay: z.string().nullable().default(null),
    /** `telemetry_choice_made` events counted against their own daily allowance. */
    choiceCapCount: z.number().int().min(0).default(0),
    /** The UTC day {@link turnCapCount} counts. */
    turnCapDay: z.string().nullable().default(null),
    /** `agent_turn_completed` events counted against their own daily allowance. */
    turnCapCount: z.number().int().min(0).default(0),
    /** The UTC day {@link aiTraceCapCount} counts. */
    aiTraceCapDay: z.string().nullable().default(null),
    /** Sampled AI traces counted against their own daily allowance (DOR-5005). */
    aiTraceCapCount: z.number().int().min(0).default(0),
    /** The UTC day the last `$groupidentify` was sent (DOR-5009). */
    groupIdentifyDay: z.string().nullable().default(null),
    /** The install group's facts as last sent, as JSON, so a change is noticed. */
    groupIdentifyFacts: z.string().nullable().default(null),
    /** The last version that started with sharing on. */
    lastVersion: z.string().nullable().default(null),
    /** How the last run with sharing on ended. */
    run: z.enum(RUN_STATES).nullable().default(null),
    // Loose, so a key this version does not know survives its rewrite: an older
    // build run for a day no longer erases a newer build's allowance counters.
    // The record stays on this computer; every reader takes named fields only.
  })
  .loose();

/** The record, as read. */
export type FunnelState = z.infer<typeof FunnelStateSchema>;

/** A fresh record: nothing recorded yet. */
export function emptyFunnelState(): FunnelState {
  return FunnelStateSchema.parse({});
}

/** Where the record lives under a data directory. */
export function funnelStatePath(dorkHome: string): string {
  return path.join(dorkHome, FUNNEL_STATE_FILENAME);
}

/**
 * Read the record, or `null` when there is no file (nothing recorded yet). An
 * unreadable or corrupt file reads as a fresh record.
 */
export function readFunnelState(filePath: string): FunnelState | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  try {
    return FunnelStateSchema.parse(JSON.parse(raw));
  } catch {
    return emptyFunnelState();
  }
}

/**
 * Persist the record through a unique temp file and a rename, so a crash
 * mid-write never leaves a torn file. A failed write only risks a repeat event.
 */
function writeFunnelState(filePath: string, state: FunnelState): void {
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    // Telemetry must never surface to the user.
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Change some fields of the record and write it back, keeping the rest.
 *
 * @param filePath - The record's path.
 * @param change - The fields to set, given the record as it is now.
 */
export function updateFunnelState(
  filePath: string,
  change: (state: FunnelState) => Partial<FunnelState>
): void {
  const state = readFunnelState(filePath) ?? emptyFunnelState();
  writeFunnelState(filePath, { ...state, ...change(state) });
}

let restartRequested = false;

/** Note that the coming shutdown is a restart someone asked for. */
export function noteRestartRequested(): void {
  restartRequested = true;
}

/**
 * Where the desktop entry finds {@link noteRestartRequested}, in the same
 * process: its supervisor restarts the server and installs updates through a
 * shutdown message, never through `/api/admin/restart`. A global rather than an
 * import because the desktop bundles the server separately (as
 * `DESKTOP_SIGN_IN_MINT` does).
 */
const DESKTOP_RESTART_NOTE = Symbol.for('dorkos.desktop.noteRestartRequested');

(globalThis as Record<symbol, unknown>)[DESKTOP_RESTART_NOTE] = noteRestartRequested;

/**
 * Record how this run ended, at a graceful shutdown: `restarting` after
 * {@link noteRestartRequested}, otherwise `stopped`. Only a record this run
 * marked `running` is changed, so an install that never started the funnel
 * gets no file.
 *
 * @param filePath - The record's path.
 */
export function recordRunEnded(filePath: string): void {
  const restarting = restartRequested;
  restartRequested = false;
  const state = readFunnelState(filePath);
  if (state?.run !== 'running') return;
  writeFunnelState(filePath, { ...state, run: restarting ? 'restarting' : 'stopped' });
}
