/** Resolve the launch environment and acquire the matching Codex process. */
import { childEnvironment } from '../../shared/runtime-environment-config.js';
import { CreditsUnavailableError } from '../../../core/cloud/credits-protocols.js';
import { creditsCodexHome, resolveCodexHome } from '../codex-home.js';
import { codexCreditsAppServerEnv, ensureCreditsCodexHome } from '../credits-launch.js';
import {
  processKeyOf,
  type CodexAppServerPool,
  type CodexAppServerProcess,
} from '../app-server/process-pool.js';
import { CodexProcessGivenUpError, codexLoadGuard } from '../policy/profile-load.js';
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
 * @throws {CodexLoadRestingError} While a load that timed out here rests, so a
 *   retry starts no process either.
 */
export async function acquireCodexProcess(
  request: Pick<CodexTurnRequest, 'binary' | 'launch' | 'cwd'>,
  accounts: readonly string[],
  pool: CodexAppServerPool,
  options: AppServerTransportOptions
): Promise<CodexAppServerProcess> {
  const onCredits = request.launch.home === 'credits';
  if (onCredits) {
    if (!options.creditsRelay?.()) throw new CreditsUnavailableError('unreachable', 'Codex');
    ensureCreditsCodexHome();
  }
  const spec = launchSpec(request.binary, options, onCredits);
  codexLoadGuard.assertRested(spec.codexHome, request.cwd);
  noteCodexAccountLayout(spec.codexHome, accounts);
  return pool.acquire(spec);
}

function launchSpec(binary: string, options: AppServerTransportOptions, onCredits: boolean) {
  if (onCredits)
    return {
      binary,
      codexHome: creditsCodexHome(),
      onCredits,
      env:
        options.environment?.credits() ??
        codexCreditsAppServerEnv(childEnvironment('codex', 'turn')),
    };
  const env = options.environment?.person() ?? childEnvironment('codex', 'turn');
  return { binary, codexHome: resolveCodexHome(env), env };
}

/** Whether a turn should open again, in a new process: see {@link CodexProcessGivenUpError}. */
export function gaveUp(err: unknown): boolean {
  return err instanceof CodexProcessGivenUpError;
}

/** Compare with the same local launch selection without acquiring a second process. */
export function launchProcessCurrent(
  process: CodexAppServerProcess,
  options: AppServerTransportOptions
): boolean {
  return (
    process.isOpen &&
    !process.stale &&
    processKeyOf(launchSpec(process.spec.binary, options, !!process.spec.onCredits)) ===
      process.launchKey
  );
}
