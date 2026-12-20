/**
 * The one line at the top of Privacy & data that says telemetry is off on this computer
 * (DOR-5745). Every control the kill switch turns off points at it, so a screen reader hears why.
 *
 * @module features/settings/lib/kill-switch-line
 */

/** The line's element id. Privacy & data draws it once, so a fixed id is unique. */
export const KILL_SWITCH_LINE_ID = 'privacy-kill-switch-line';

/**
 * The `aria-describedby` value for a control: its own ids, plus the kill-switch line while the
 * kill switch is on.
 *
 * @param killSwitch - Whether DO_NOT_TRACK or a build or org kill switch is on.
 * @param ids - The control's own describing ids; empty ones are skipped.
 * @returns The ids joined with spaces, or `undefined` when there are none.
 */
export function describedByWithKillSwitch(
  killSwitch: boolean,
  ...ids: (string | undefined)[]
): string | undefined {
  const all = [...ids, killSwitch ? KILL_SWITCH_LINE_ID : undefined].filter(Boolean);
  return all.length > 0 ? all.join(' ') : undefined;
}
