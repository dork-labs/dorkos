/**
 * What the app says when a signed-out account is signed in again (DOR-3115).
 *
 * @module widgets/app-banner/lib/recovery-toast
 */

/** A toast's title and the line under it. */
export interface RecoveryToastCopy {
  title: string;
  description: string;
}

/**
 * The toast for one account signed in again, or `null` when nobody waited on
 * it: the banner going away already says it is back.
 *
 * @param name - The account's name, such as "Work".
 * @param waiting - How many agents waited on it while it was signed out.
 */
export function recoveryToastCopy(name: string, waiting: number): RecoveryToastCopy | null {
  if (waiting <= 0) return null;
  const agents = waiting === 1 ? '1 agent' : `${waiting} agents`;
  return {
    title: `${name} is signed in again`,
    description: `${agents} picked up where ${waiting === 1 ? 'it' : 'they'} stopped.`,
  };
}
