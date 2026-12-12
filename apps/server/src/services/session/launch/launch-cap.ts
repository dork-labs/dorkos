/**
 * The launch cap (`runtimes.maxAgentChats`, DOR-3413): how many chats nobody
 * typed into may have a live turn at once. The counter `dispatchSessionMessage`
 * claims a slot on, and the one admission reads (spec `turns-survive-restarts`
 * §3.5, `machine_full`). Its own module so the space side can read it without
 * loading the launch path.
 *
 * @module services/session/launch/launch-cap
 */
import { configManager } from '../../core/config-manager.js';
import { logger } from '../../../lib/logger.js';

/**
 * How many sessions nobody typed into (see
 * {@link DispatchSessionMessageOpts.countsTowardLaunchCap}) may have a live turn
 * at once, when `runtimes.maxAgentChats` cannot be read. The 2026-09-25 drain
 * reached a machine load near 500 (spec `claude-account-fleet` D5 "Load cap",
 * D9 "Automatic handoff").
 *
 * @internal Exported for testing.
 */
export const AGENT_LAUNCH_MAX_LIVE = 8;

/** The setting a person raises the cap with, as the refusals name it. */
const AGENT_LAUNCH_CAP_SETTING = 'runtimes.maxAgentChats';

/**
 * The cap in force right now: `runtimes.maxAgentChats` (DOR-3413), read at each
 * launch so a change applies to the next one without a restart.
 */
export function agentLaunchMaxLive(): number {
  try {
    const configured = configManager.get('runtimes')?.maxAgentChats;
    if (typeof configured === 'number' && Number.isInteger(configured) && configured > 0) {
      return configured;
    }
  } catch (err) {
    logger.debug('[launch-session] config unavailable, using the default chat cap', {
      err: String(err),
    });
  }
  return AGENT_LAUNCH_MAX_LIVE;
}

/** Where a person changes the cap in the app, as the agent-facing sentences name it (DOR-3441). */
const AGENT_LAUNCH_CAP_PLACE = 'the Control Center, under "Agent chats at once"';

/**
 * The sentence a launch the cap holds back says why with: it waits for a slot,
 * a person can raise the limit in the app (the setting's name too, for
 * `dorkos config set`), and the agent can ask with `set_max_agent_chats`
 * (DOR-3441 follow-up).
 */
export function agentLaunchCapMessage(): string {
  return (
    `Every agent chat slot is taken (${agentLaunchMaxLive()}), so this waits for one to finish. ` +
    `A person can raise the limit in ${AGENT_LAUNCH_CAP_PLACE} (${AGENT_LAUNCH_CAP_SETTING}), ` +
    'or you can ask with the set_max_agent_chats tool.'
  );
}

/** One entry per held start or unsettled capped launch. */
const cappedSlots = new Set<LaunchReservation>();

interface LaunchOwner {
  sessionId: string;
  runId?: string;
}

/** A local hold that only the approved chat's attempt can take into dispatch. */
export interface LaunchReservation {
  heldFor(owner: LaunchOwner): boolean;
  bindFirstRun(owner: { sessionId: string; runId: string }): boolean;
  cancel(): void;
  adopt(owner: LaunchOwner): (() => void) | undefined;
}

/**
 * Reserve one slot before any await. The holder can cancel or pass it once
 * to the same chat's launch. If the run was already assigned, it must match.
 *
 * @param owner - The original chat and its run, when already assigned.
 * @returns The holder of the slot, or undefined when capacity is full.
 */
export function reserveCappedLaunch({
  sessionId,
  runId: firstRun,
}: LaunchOwner): LaunchReservation | undefined {
  if (isAgentLaunchCapFull()) return undefined;
  let held = true;
  let runId = firstRun;
  const release = () => {
    cappedSlots.delete(reservation);
  };
  const reservation = Object.freeze({
    heldFor(owner: LaunchOwner) {
      return held && owner.sessionId === sessionId && owner.runId === runId;
    },
    bindFirstRun(owner: { sessionId: string; runId: string }) {
      if (!held || owner.sessionId !== sessionId || runId !== undefined) return false;
      runId = owner.runId;
      return true;
    },
    cancel() {
      if (!held) return;
      held = false;
      release();
    },
    adopt(owner: LaunchOwner) {
      if (!held || owner.sessionId !== sessionId) return undefined;
      if (runId !== undefined && owner.runId !== runId) return undefined;
      held = false;
      return release;
    },
  });
  cappedSlots.add(reservation);
  return reservation;
}

/** Whether this capacity owner still holds the exact chat and attempt's slot. */
export function holdsCappedLaunch(reservation: LaunchReservation, owner: LaunchOwner) {
  return cappedSlots.has(reservation) && reservation.heldFor(owner);
}

/** Take the exact held slot into dispatch, or acquire the ordinary caller's own slot. */
export function adoptCappedLaunch(owner: LaunchOwner, reservation?: LaunchReservation) {
  if (reservation && !holdsCappedLaunch(reservation, owner)) return undefined;
  return (reservation ?? reserveCappedLaunch(owner))?.adopt(owner);
}

/**
 * How many agent chats hold a slot right now. Can be above
 * {@link agentLaunchMaxLive} after the cap is lowered: running chats finish,
 * and new ones wait.
 */
export function agentLaunchSlotsInUse(): number {
  return cappedSlots.size;
}

/**
 * Whether every slot under {@link agentLaunchMaxLive} is taken right now.
 */
export function isAgentLaunchCapFull(): boolean {
  return cappedSlots.size >= agentLaunchMaxLive();
}

/** The local prepared attempt's held slot and final owner check. */
export interface PreparedLaunch {
  reservation: LaunchReservation;
  ownerIsCurrent(): boolean;
}
