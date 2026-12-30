/**
 * What a runtime does with a chat's copy the moment it exists: hand it over, or delete it.
 *
 * @module services/runtimes/shared/keep-copy
 */
import type { ForkSessionOpts } from '@dorkos/shared/agent-runtime';

/**
 * Hand a new copy's id to the caller's `onCopied`. When that throws, delete the copy and throw the
 * reason on, with the delete's own error beside it when that fails too.
 *
 * @param copyId - The copy, by the id the caller knows it by.
 * @param onCopied - What the caller does with it, if anything.
 * @param remove - Deletes the copy.
 */
export async function keepCopy(
  copyId: string,
  onCopied: ForkSessionOpts['onCopied'],
  remove: () => Promise<unknown>
): Promise<void> {
  try {
    onCopied?.(copyId);
  } catch (reason) {
    try {
      await remove();
    } catch (left) {
      throw new AggregateError(
        [reason, left],
        `The copy ${copyId} could not be kept, and could not be deleted: ${String(left)}`,
        { cause: left }
      );
    }
    throw reason;
  }
}
