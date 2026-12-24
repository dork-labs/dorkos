/** A green refusal-only suite proves no native masks at that level. */
import assert from 'node:assert/strict';

/**
 * Fail unless a protected native row started at each of `modes`. Linux Full
 * starts nowhere through the transport while a folder above a hidden path
 * could move; its masks are proven on the rendered profile instead.
 */
export function assertProtectionStarts(
  counts: Record<string, number>,
  modes: readonly string[] = ['default', 'acceptEdits', 'bypassPermissions']
): void {
  for (const mode of modes)
    assert((counts[mode] ?? 0) > 0, `No protected native row started at ${mode}`);
}
