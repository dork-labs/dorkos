/**
 * Stops DorkOS on a computer it can't run on, before it opens any data.
 *
 * @module cli/stop-if-too-old
 */
import {
  checkGlibcVersion,
  checkNodeVersion,
  formatDiagnostic,
  unsupportedComputerExitCode,
} from './startup-diagnostics.js';

/**
 * This computer's glibc version, or null when there is none (Mac, Windows, and
 * Alpine's musl) or it can't be read. Null never stops DorkOS.
 */
function glibcVersion(): string | null {
  if (process.platform !== 'linux') return null;
  try {
    // Without this, the report looks up the host name of every open socket.
    // Object.assign, because Node's types don't list this setting yet.
    Object.assign(process.report, { excludeNetwork: true });
    const { header } = process.report.getReport() as {
      header: { glibcVersionRuntime?: string };
    };
    return header.glibcVersionRuntime ?? null;
  } catch {
    return null;
  }
}

/** Say why and exit when this computer's Node.js or Linux is too old for DorkOS. */
export function stopIfTooOld(): void {
  const issue = checkNodeVersion() ?? checkGlibcVersion(glibcVersion());
  if (!issue) return;
  console.error(formatDiagnostic(issue));
  process.exit(unsupportedComputerExitCode());
}
