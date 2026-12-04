/** Resolve the launch environment and acquire the matching Codex process. */
import { childEnvironment } from '../../shared/runtime-environment-config.js';
import { CreditsUnavailableError } from '../../../core/cloud/credits-protocols.js';
import { creditsCodexHome, resolveCodexHome } from '../codex-home.js';
import { codexCreditsAppServerEnv, ensureCreditsCodexHome } from '../credits-launch.js';
import type { CodexAppServerPool, CodexAppServerProcess } from '../app-server/process-pool.js';
import { noteCodexAccountLayout } from './account-folder-notice.js';
import type { CodexTurnRequest } from './codex-transport.js';
import type { AppServerTransportOptions } from './app-server-transport.js';

/**
 * Acquire the person's or credits process without transport bookkeeping.
 *
 * @param request - Resolved binary and billing source.
 * @param accounts - Claude account folders from this turn's file policy.
 * @param pool - Processes shared by the transport.
 * @param options - Launch environment and relay collaborators.
 */
export async function acquireCodexProcess(
  request: Pick<CodexTurnRequest, 'binary' | 'launch'>,
  accounts: readonly string[],
  pool: CodexAppServerPool,
  options: AppServerTransportOptions
): Promise<CodexAppServerProcess> {
  const onCredits = request.launch.home === 'credits';
  if (onCredits) {
    if (!options.creditsRelay?.()) throw new CreditsUnavailableError('unreachable', 'Codex');
    ensureCreditsCodexHome();
  }
  const env = onCredits
    ? (options.environment?.credits() ??
      codexCreditsAppServerEnv(childEnvironment('codex', 'turn')))
    : (options.environment?.person() ?? childEnvironment('codex', 'turn'));
  const codexHome = onCredits ? creditsCodexHome() : resolveCodexHome(env);
  noteCodexAccountLayout(codexHome, accounts);
  return pool.acquire({
    binary: request.binary,
    codexHome,
    env,
    ...(onCredits ? { onCredits } : {}),
  });
}
