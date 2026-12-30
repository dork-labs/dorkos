/**
 * Stops DorkOS on a computer it can't run on, before it opens any data.
 *
 * @module cli/stop-if-too-old
 */
import { checkNodeVersion, formatDiagnostic } from './startup-diagnostics.js';

/** Say why and exit when this computer's Node.js is too old for DorkOS. */
export function stopIfTooOld(): void {
  const issue = checkNodeVersion();
  if (!issue) return;
  console.error(formatDiagnostic(issue));
  process.exit(1);
}
