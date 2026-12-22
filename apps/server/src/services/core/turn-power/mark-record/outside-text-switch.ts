/**
 * The "Outside text" switch (spec `fewer-asks` §7.1), as the mark reads it: which stop an agent's
 * reads follow right now. `ask` marks the turn as before; `record-only` and `off` record the read
 * and mark nothing. The stop is worked out per read, never copied into a turn's record, so a
 * person's change applies from the next read.
 *
 * ## Fails toward marking
 *
 * Every path that can't tell answers `ask`: no port (before boot, and in tests), no agent named,
 * an agent the registry doesn't know, or a read that throws.
 *
 * ## The carried-hold seam
 *
 * A read the switch let through still joins the chat's ever-read set as itself (§8.2.1, option 1:
 * the history keeps every source). Whether such a source blocks what the chat's messages carry is
 * decided when the hold is checked, by {@link carriedSourceCleared}: a trusted source, or any
 * source of a chat whose agent's switch is Off at that moment, is cleared. Record only clears
 * nothing there: its reads carry as they always did.
 *
 * @module services/core/turn-power/mark-record/outside-text-switch
 */
import type { OutsideTextStop } from '@dorkos/shared/permissions';
import { logger } from '../../../../lib/logger.js';
import type { MarkRecordSource } from './mark-source.js';
import { isTrustedSource, type TrustedSourceContext } from './trusted-sources.js';

/** Where the switch reads an agent's stop. Set once at boot. */
export interface OutsideTextPort {
  /**
   * The stop the agent at this home follows: its own, the person-set floor holding it, else what
   * it inherits (everyone's, or Ask for an agent the owner didn't make).
   */
  stopAt: (agentPath: string) => OutsideTextStop;
}

let port: OutsideTextPort | undefined;

/**
 * Set where the switch reads from, or `undefined` to answer Ask for every agent. Called once at
 * startup.
 *
 * @param next - The port.
 */
export function setOutsideTextPort(next: OutsideTextPort | undefined): void {
  port = next;
}

/**
 * The stop an agent's reads follow now; Ask whenever it can't be told.
 *
 * @param agentPath - The agent's home, from its verified identity.
 */
export function outsideTextStopFor(agentPath: string | undefined): OutsideTextStop {
  if (!port || !agentPath) return 'ask';
  try {
    return port.stopAt(agentPath);
  } catch (err) {
    logger.debug('[outside-text] could not read an agent’s stop; it asks', { err: String(err) });
    return 'ask';
  }
}

/**
 * Whether one source a chat's hold carries is cleared when the hold is checked (spec `fewer-asks`
 * §8.2 build notes): the owner trusts it now, or the sending agent's switch is Off now. The
 * carried-hold check calls this for every carried source, with the SENDING chat's agent.
 *
 * @param source - One source the sending chat read.
 * @param context - The sending chat's agent.
 * @internal The seam the carried-hold check (fewer-asks 5b) calls; tests use it today.
 */
export function carriedSourceCleared(
  source: MarkRecordSource,
  context: TrustedSourceContext
): boolean {
  return isTrustedSource(source, context) || outsideTextStopFor(context.agentPath) === 'off';
}
