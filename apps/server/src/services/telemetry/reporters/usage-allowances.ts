/**
 * The usage reporter's daily allowances: how many events of each kind one
 * install sends per UTC day.
 *
 * Most usage events share {@link USAGE_DAILY_CAP}. The chatty ones
 * (`message_sent`, `chat_opened`) have their own, so a busy day of chatting
 * cannot spend it, and the rare product events (an agent, room, schedule or
 * connection created, and the like) have a small one of their own, so a busy
 * day never silences them and a runaway loop still stays bounded.
 * `server_restarted`, `telemetry_choice_made` and `agent_turn_completed` have
 * their own as well. The once-a-day events and the onboarding and update
 * events are outside every allowance.
 *
 * Each count is kept in the funnel record (`./funnel-state`), so a restart
 * does not reset it. An event over its allowance is dropped whole. Drops are
 * tallied by allowance and logged at info once per UTC day (and at shutdown),
 * with counts only: no content, no ids.
 *
 * @module services/telemetry/reporters/usage-allowances
 */
import type { TelemetryEventName } from '@dorkos/shared/telemetry-events';

import { logger } from '../../../lib/logger.js';
import { funnelStatePath, readFunnelState, updateFunnelState } from './funnel-state.js';

/**
 * Most usage events one install sends per UTC day on the shared allowance.
 *
 * @internal Exported for testing.
 */
export const USAGE_DAILY_CAP = 60;

/**
 * Most `message_sent` and `chat_opened` events, together, one install sends per UTC day.
 *
 * @internal Exported for testing.
 */
export const CHATTY_DAILY_CAP = 60;

/**
 * Most rare product events ({@link RARE_EVENTS}), together, one install sends per UTC day.
 *
 * @internal Exported for testing.
 */
export const RARE_DAILY_CAP = 30;

/**
 * Most `server_restarted` events one install sends per UTC day, on their own allowance.
 *
 * @internal Exported for testing.
 */
export const SERVER_RESTARTED_DAILY_CAP = 10;

/**
 * Most `telemetry_choice_made` events one install sends per UTC day, on their own allowance.
 *
 * @internal Exported for testing.
 */
export const TELEMETRY_CHOICE_DAILY_CAP = 3;

/**
 * Most `agent_turn_completed` events one install sends per UTC day, on their own allowance.
 *
 * @internal Exported for testing.
 */
export const AGENT_TURN_DAILY_CAP = 100;

/**
 * The events outside every allowance. The once-a-day events already send at
 * most once a day; the rest happen a handful of times in an install's life.
 * Counting them would let a busy day silence them.
 */
const CAP_EXEMPT: ReadonlySet<TelemetryEventName> = new Set([
  'instance_active',
  'workspace_snapshot',
  'app_updated',
  'onboarding_step_completed',
  'onboarding_completed',
]);

/** The events a person sends many of on an ordinary day. */
const CHATTY_EVENTS: ReadonlySet<TelemetryEventName> = new Set(['message_sent', 'chat_opened']);

/**
 * Product events that happen a few times a day at most. The dashboards count
 * them one by one, so losing one to a busy day of chatting would skew them.
 *
 * @internal Exported for testing.
 */
export const RARE_EVENTS: ReadonlySet<TelemetryEventName> = new Set([
  'agent_created',
  'agent_paused',
  'room_created',
  'schedule_created',
  'connection_granted',
  'connection_removed',
  'mcp_server_added',
  'extension_installed',
]);

/** One daily allowance: its limit, its name in the log, and where the funnel record keeps its count. */
type DailyAllowance = { readonly max: number; readonly label: string } & (
  | { readonly dayField: 'capDay'; readonly countField: 'capCount' }
  | { readonly dayField: 'chattyCapDay'; readonly countField: 'chattyCapCount' }
  | { readonly dayField: 'rareCapDay'; readonly countField: 'rareCapCount' }
  | { readonly dayField: 'restartCapDay'; readonly countField: 'restartCapCount' }
  | { readonly dayField: 'choiceCapDay'; readonly countField: 'choiceCapCount' }
  | { readonly dayField: 'turnCapDay'; readonly countField: 'turnCapCount' }
);

/** The shared allowance most usage events count against. */
const USAGE_ALLOWANCE: DailyAllowance = {
  max: USAGE_DAILY_CAP,
  label: 'usage',
  dayField: 'capDay',
  countField: 'capCount',
};

/** The chatty events' own allowance, so they never spend the shared one. */
const CHATTY_ALLOWANCE: DailyAllowance = {
  max: CHATTY_DAILY_CAP,
  label: 'chatty',
  dayField: 'chattyCapDay',
  countField: 'chattyCapCount',
};

/** The rare product events' own allowance: small, so a loop stays bounded. */
const RARE_ALLOWANCE: DailyAllowance = {
  max: RARE_DAILY_CAP,
  label: 'rare',
  dayField: 'rareCapDay',
  countField: 'rareCapCount',
};

/**
 * `server_restarted`'s own allowance: a crash loop could repeat it, so it has
 * a ceiling, but it never spends the shared one.
 */
const RESTART_ALLOWANCE: DailyAllowance = {
  max: SERVER_RESTARTED_DAILY_CAP,
  label: 'server_restarted',
  dayField: 'restartCapDay',
  countField: 'restartCapCount',
};

/**
 * `telemetry_choice_made`'s own allowance: a person turns sharing on rarely,
 * so a few a day is plenty, and switching it on and off over and over cannot
 * send many.
 */
const CHOICE_ALLOWANCE: DailyAllowance = {
  max: TELEMETRY_CHOICE_DAILY_CAP,
  label: 'telemetry_choice_made',
  dayField: 'choiceCapDay',
  countField: 'choiceCapCount',
};

/**
 * `agent_turn_completed`'s own allowance: one per agent turn, so a busy day
 * has many, and they would otherwise spend the shared allowance in an hour.
 */
const TURN_ALLOWANCE: DailyAllowance = {
  max: AGENT_TURN_DAILY_CAP,
  label: 'agent_turn_completed',
  dayField: 'turnCapDay',
  countField: 'turnCapCount',
};

/** The allowance an event counts against, or `null` for one outside them all. */
function allowanceFor(event: TelemetryEventName): DailyAllowance | null {
  if (CAP_EXEMPT.has(event)) return null;
  if (CHATTY_EVENTS.has(event)) return CHATTY_ALLOWANCE;
  if (RARE_EVENTS.has(event)) return RARE_ALLOWANCE;
  if (event === 'server_restarted') return RESTART_ALLOWANCE;
  if (event === 'telemetry_choice_made') return CHOICE_ALLOWANCE;
  if (event === 'agent_turn_completed') return TURN_ALLOWANCE;
  return USAGE_ALLOWANCE;
}

/** Live allowance counts and today's drop tally for one registered reporter. */
export interface AllowanceState {
  dorkHome: string;
  /** Clock for the UTC day. */
  now: () => Date;
  /** Each allowance's count for today, loaded from the funnel record on its first event. */
  counts: Map<DailyAllowance, { day: string; count: number }>;
  /** Events dropped on `day`, by allowance label; logged once that day is over. */
  drops: { day: string; byLabel: Map<string, number> } | null;
}

/** A fresh allowance state for a reporter. */
export function createAllowanceState(dorkHome: string, now: () => Date): AllowanceState {
  return { dorkHome, now, counts: new Map(), drops: null };
}

/**
 * Count one event against today's allowance, or refuse it when the allowance
 * is spent. Events outside every allowance always pass. A record that cannot
 * be read or written never blocks an event, and nothing here throws.
 *
 * @param s - The reporter's allowance state.
 * @param event - The event about to be queued.
 * @returns Whether the event may be sent.
 */
export function admitUsageEvent(s: AllowanceState, event: TelemetryEventName): boolean {
  const allowance = allowanceFor(event);
  if (!allowance) return true;
  try {
    return countAgainst(s, allowance);
  } catch {
    return true;
  }
}

/** The body of {@link admitUsageEvent}. */
function countAgainst(s: AllowanceState, allowance: DailyAllowance): boolean {
  const today = utcDay(s);
  const file = funnelStatePath(s.dorkHome);
  let held = s.counts.get(allowance);
  if (!held || held.day !== today) {
    const stored = readFunnelState(file);
    const count = stored?.[allowance.dayField] === today ? stored[allowance.countField] : 0;
    held = { day: today, count };
    s.counts.set(allowance, held);
  }
  if (held.count >= allowance.max) {
    tallyDrop(s, today, allowance.label);
    return false;
  }
  held.count += 1;
  const { day, count } = held;
  updateFunnelState(file, () => ({ [allowance.dayField]: day, [allowance.countField]: count }));
  return true;
}

/** Count one dropped event, first logging an earlier day's tally. */
function tallyDrop(s: AllowanceState, today: string, label: string): void {
  if (s.drops && s.drops.day !== today) logDrops(s);
  s.drops ??= { day: today, byLabel: new Map() };
  s.drops.byLabel.set(label, (s.drops.byLabel.get(label) ?? 0) + 1);
}

/**
 * Log the drop tally at info and clear it, once its UTC day is over or, with
 * `endOfRun`, now. One line per day: counts by allowance, nothing else.
 *
 * @param s - The reporter's allowance state.
 * @param options - `endOfRun` logs today's tally too (at shutdown).
 */
export function logDroppedUsageEvents(s: AllowanceState, options: { endOfRun: boolean }): void {
  try {
    if (!s.drops) return;
    if (!options.endOfRun && s.drops.day === utcDay(s)) return;
    logDrops(s);
  } catch {
    // Telemetry must never surface to the user.
  }
}

/** Write the tally's one log line and clear it. */
function logDrops(s: AllowanceState): void {
  const drops = s.drops;
  s.drops = null;
  if (!drops) return;
  const parts = [...drops.byLabel].map(([label, n]) => `${label} ${n}`).join(', ');
  try {
    logger.info(`[Telemetry] Usage events over the daily allowances on ${drops.day}: ${parts}`);
  } catch {
    // A failed log line must never let an event past its allowance.
  }
}

/** Today's UTC day, `YYYY-MM-DD`. */
function utcDay(s: AllowanceState): string {
  return s.now().toISOString().slice(0, 10);
}
