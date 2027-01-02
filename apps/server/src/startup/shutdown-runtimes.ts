/** Join the existing host runtimes and exact owned computer before releasing server authority. */
import type { CreditsRelay } from '../services/core/cloud/credits-relay.js';
import { openCodeServerManager } from '../services/runtimes/opencode/index.js';
import { codexAppServerPool } from '../services/runtimes/codex/app-server/process-pool.js';
import { shutdownSessionPumps } from '../services/runtimes/claude-code/sessions/session-pump-registry.js';
import { flushPackageHookReports } from '../services/harness/package-hook-reports.js';
import { flushCountedLines } from '../services/runs/records/hourly-cap.js';
import { logger } from '../lib/logger.js';
import { shutdownComputers } from './computers.js';

/** Why the app is draining a runtime's owned work. */
export type ShutdownReason = 'authority' | 'shutdown';

/** Preserve host shutdown order, while also retaining and stopping the computer disk. */
export async function shutdownRuntimes(
  creditsRelay: CreditsRelay | null,
  reason: ShutdownReason = 'shutdown',
  onOpenCodeStopped?: () => void
): Promise<void> {
  try {
    await shutdownComputers();
  } catch {
    // Later index.ts cleanup still owns remote commands, observers and server authority.
    logger.warn('[Computer] shutdown stop unconfirmed', { reason: 'shutdown', code: 'stop-threw' });
  }
  try {
    await openCodeServerManager.shutdown();
    onOpenCodeStopped?.();
  } catch {
    logger.warn('[OpenCode] sidecar shutdown could not be confirmed');
  }
  await codexAppServerPool.shutdown(reason);
  await creditsRelay?.close();
  await shutdownSessionPumps();
  // No turn is left to find a changed package, and Activity still takes a line.
  flushPackageHookReports();
  flushCountedLines();
}
