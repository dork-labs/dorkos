import type { ProbeCommand } from './harnesses.js';
import type { ProbeResult } from './probe-report.js';

/** Complete one probe with the verified Windows owner and report its start and cleanup. */
export function runWindowsOwnedProbe(
  probe: ProbeCommand,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  selection: { manifestSha256: string; mainSignal: AbortSignal; scopeSignal: AbortSignal }
): Promise<ProbeResult & Required<Pick<ProbeResult, 'start' | 'cleanup'>>>;
