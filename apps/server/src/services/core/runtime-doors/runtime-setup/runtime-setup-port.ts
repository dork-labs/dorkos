/**
 * What the runtime setup capabilities (`runtime-setup-reads.ts`, `runtime-setup-writes.ts`) ask
 * the computer that runs the runtimes. The composition layer wires it in
 * ({@link setRuntimeSetupPort}, from `routes/runtime-settings-reader.ts`), so these front-door
 * modules import no runtime code.
 *
 * @module services/core/runtime-doors/runtime-setup/runtime-setup-port
 */
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { LOGIN_RUNTIME_TYPES } from '@dorkos/shared/agent-runtime';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import type {
  DelegatedLoginResult,
  DoeCreditsCatalog,
  OllamaInstalledModel,
  OllamaInstallMethod,
  OllamaModelCatalog,
  OllamaStatus,
} from '@dorkos/shared/runtime-connect';

import { CapabilityToolError } from '../../capabilities/capability-definition.js';
import { RUNTIME_READ_SENTENCES } from '../runtime-read-refusals.js';

/** Which account a vendor sign-in is for, as the caller named it: never a folder. */
interface LoginPin {
  readonly accountId?: string;
  readonly sessionId?: string;
}

/** What starting a vendor sign-in came to. */
type LoginOutcome =
  | { readonly kind: 'done'; readonly result: DelegatedLoginResult }
  /** No registered account matches, or a person told DorkOS never to use it. */
  | { readonly kind: 'account-unusable' }
  /** An account was named for a runtime that has none. */
  | { readonly kind: 'no-accounts' };

/** An account's usage after one check, and how the check went. */
interface AccountUsageCheck {
  readonly account: AccountUsage;
  readonly probe: 'ok' | 'unavailable' | 'failed' | 'throttled';
  readonly reason?: string;
}

/** What one account usage check came to. */
type AccountUsageOutcome =
  | { readonly kind: 'checked'; readonly check: AccountUsageCheck }
  /** No Claude Code account has that id. */
  | { readonly kind: 'unknown-account' }
  /** The usage store is not running yet. */
  | { readonly kind: 'not-ready' };

/** The runtime setup work, as the running server does it. A failure throws. */
export interface RuntimeSetupPort {
  /**
   * The models DorkOS credits offer in one wire format, and the credits endpoint for it.
   *
   * @param protocol - The wire format.
   */
  creditsModels(protocol: DoeInferenceConfig['protocol']): Promise<DoeCreditsCatalog>;
  /** Whether Ollama runs here, its models with an estimate for each, and how to install it. */
  findOllama(): Promise<
    OllamaStatus & { installed: OllamaInstalledModel[]; installMethod: OllamaInstallMethod }
  >;
  /** The suggested coding models, each with an estimate for this computer. */
  ollamaModels(): Promise<OllamaModelCatalog>;
  /**
   * Run a vendor's own sign-in, which opens a browser on this computer. The account is resolved
   * from server records.
   *
   * @param type - The runtime.
   * @param pin - The account or chat it is for.
   */
  startLogin(type: (typeof LOGIN_RUNTIME_TYPES)[number], pin: LoginPin): Promise<LoginOutcome>;
  /**
   * Save the DorkOS model setup, keeping a saved key while its endpoint stays the same.
   *
   * @param next - The setup, without a key reference.
   */
  saveInference(next: DoeInferenceConfig): void;
  /**
   * Check one Claude account's usage without running a turn.
   *
   * @param accountId - A registry id, or `default`.
   */
  checkAccountUsage(accountId: string): Promise<AccountUsageOutcome>;
  /**
   * Stop offering one found Claude account folder.
   *
   * @param folder - The folder, as the found list gave it.
   * @returns `not-found` when the list does not offer that folder.
   */
  hideFoundFolder(folder: string): 'hidden' | 'not-found';
}

/** Set by the running server; absent, every call says the runtimes are still starting. */
let port: RuntimeSetupPort | undefined;

/**
 * Teach the runtime setup capabilities where to work.
 *
 * @param next - The port; `undefined` leaves every call answering that it is not ready.
 */
export function setRuntimeSetupPort(next: RuntimeSetupPort | undefined): void {
  port = next;
}

/** The port, or the refusal for a server that has not wired one. */
export function runtimeSetup(): RuntimeSetupPort {
  if (!port) {
    throw new CapabilityToolError({
      code: 'RUNTIMES_UNAVAILABLE',
      error: RUNTIME_READ_SENTENCES.notReady,
    });
  }
  return port;
}
