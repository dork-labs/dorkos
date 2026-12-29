/**
 * What a `person-at-this-computer` bar says. `capabilities.ts` re-exports all of it, through
 * `capability-caller-bars.ts`.
 *
 * @module capability-person-here-bar
 */

/**
 * The whole sentences a `person-at-this-computer` bar may refuse a caller that is not a person
 * with (`person_only`, {@link PersonAtThisComputerCopy.personOnly}). Only these are ever sent, so a
 * new one is an edit here.
 */
export const PERSON_AT_THIS_COMPUTER_PERSON_ONLY = [
  // Settings → Backups (`config.list_backups`, `config.remove_backup`, `config.move_backup`, DOR-4978).
  'Only you can do this, from DorkOS.',
] as const;

/** One of {@link PERSON_AT_THIS_COMPUTER_PERSON_ONLY}. */
export type PersonAtThisComputerPersonOnly = (typeof PERSON_AT_THIS_COMPUTER_PERSON_ONLY)[number];

/**
 * The whole sentences a `person-at-this-computer` bar may refuse a caller elsewhere with
 * (`operator_only`, {@link PersonAtThisComputerCopy.notHere}). Only these are ever sent.
 */
export const PERSON_AT_THIS_COMPUTER_NOT_HERE = [
  // Settings → Backups (DOR-4978).
  'Do this on the computer DorkOS runs on.',
] as const;

/** One of {@link PERSON_AT_THIS_COMPUTER_NOT_HERE}. */
export type PersonAtThisComputerNotHere = (typeof PERSON_AT_THIS_COMPUTER_NOT_HERE)[number];

/** What one surface behind the `person-at-this-computer` bar says, as two whole sentences. */
export interface PersonAtThisComputerCopy {
  /** The `person_only` refusal: an agent, an approval token, a key, or a member who is not the owner. */
  readonly personOnly: PersonAtThisComputerPersonOnly;
  /** The `operator_only` refusal: another computer on plain `http` (the LAN, a forwarding header). */
  readonly notHere: PersonAtThisComputerNotHere;
}
