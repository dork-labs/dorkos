/**
 * What the sign-in banner says about who waits on one signed-out account
 * (DOR-3115).
 *
 * @module widgets/app-banner/lib/who-waits
 */

/**
 * The banner's second sentence for one signed-out account.
 *
 * @param names - The waiting agents' names, the longest waiting first.
 */
export function whoWaitsSentence(names: readonly string[]): string {
  if (names.length === 0) return 'Its agents and tasks wait until you sign in.';
  if (names.length === 1) return `${names[0]} is waiting.`;
  const others = names.length - 1;
  return `${names[0]} and ${others} other ${others === 1 ? 'agent' : 'agents'} are waiting.`;
}
