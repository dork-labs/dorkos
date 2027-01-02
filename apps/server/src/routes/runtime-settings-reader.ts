/**
 * Where the runtime setup doors (reads, and the setup screens' work) and this computer's own reads on the
 * capability mount read (`services/core/runtime-doors/runtime-read-capabilities.ts`
 * and `computer-read-capabilities.ts`, DOR-4978): the same services the hand
 * routes called, wired in by the composition layer so the front-door modules
 * never import runtime, session or memory code.
 *
 * @module routes/runtime-settings-reader
 */
import {
  setRuntimeSettingsReader,
  type RuntimeSettingsReader,
} from '../services/core/runtime-doors/runtime-read-capabilities.js';
import { setSigninPort } from '../services/core/runtime-doors/signin-capabilities.js';
import {
  setRuntimeSetupPort,
  type RuntimeKeyOutcome,
  type RuntimeSetupPort,
} from '../services/core/runtime-doors/runtime-setup/runtime-setup-port.js';
import { accountSigninPort } from './account-signin.js';
import { getAccountUsageStore } from '../services/core/usage/current-usage-store.js';
import { configManager } from '../services/core/config-manager.js';
import {
  findUnregisteredClaudeFolders,
  planDismissFoundFolder,
} from '../services/runtimes/claude-code/accounts/found-claude-folders.js';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { creditsModelsFor } from '../services/core/cloud/credits-models.js';
import { heldCreditsToken } from '../services/core/cloud/credits-inference.js';
import {
  creditsEndpointFor,
  creditsProtocolServed,
} from '../services/core/cloud/credits-protocols.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { isNeverUseClaudeFolder } from '../services/health/account-signin-policy.js';
import {
  AccountUsageUnavailableError,
  probeAccount,
  UnknownAccountError,
} from '../services/runtimes/claude-code/accounts/account-probe.js';
import { delegateRuntimeLogin } from '../services/runtimes/connect/delegated-login.js';
import { resolveAccountRootForSession } from '../services/runtimes/connect/resolve-session-account.js';
import { signinAccounts } from '../services/runtimes/connect/signin-accounts.js';
import { detectOllama } from '../services/runtimes/opencode/providers/ollama.js';
import {
  assessInstalledModels,
  assessOllamaModels,
} from '../services/runtimes/opencode/providers/ollama-catalog.js';
import { detectOllamaInstallMethod } from '../services/runtimes/opencode/providers/ollama-provision.js';
import {
  checkProviderCredential,
  checkRuntimeCredential,
  readOpenCodeDirectSetup,
  readRuntimeKeyStatus,
  storeProviderCredential,
  storeRuntimeCredential,
} from '../services/runtimes/connect/credentials.js';
import { ConnectError } from '../services/runtimes/connect/connect-error.js';
import { storeDoeCredential } from '../services/runtimes/connect/doe-credentials.js';
import { doeCreditsInUse, peekDoeCreditsPick } from '../services/runtimes/doe/auto-model.js';
import { readAccountEligibility } from './runtimes-account-eligibility.js';
import { deriveRuntimeReadiness } from '@dorkos/shared/agent-runtime';
import type { ComputerReader } from '../services/core/runtime-doors/computer-read-capabilities.js';
import { readerFor } from '../services/record/audit/audit-capabilities.js';
import { auditTrail, recordAudit } from '../services/record/audit/audit-trail.js';
import { machineLoadGate } from '../services/core/load-gate/machine-load-gate.js';
import { loadGateForPerson } from '../services/core/load-gate/person-actions.js';
import { readableSessionIds } from '../services/record/audit/session-visibility.js';
import { boundaryToolError } from '../services/core/directory/path-refusal.js';
import { getGitStatus } from '../services/core/git-status.js';
import { keepAwakeService } from '../services/core/keep-awake/index.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { memoryProviderStatus } from '../services/memory/registry.js';
import { keptPickOf } from '../services/runs/effects/start-payload.js';
import { getRunRecord } from '../services/runs/index.js';
import { autoModeStopStats } from '../services/telemetry/auto-mode-stops.js';
import {
  continueWithoutCheck,
  shellCheckStatus,
} from '../services/runtimes/claude-code/shell-guard/guard-service.js';
import {
  openRouterOAuthStore,
  OpenRouterError,
  storeOpenRouterKeyReference,
} from '../services/runtimes/opencode/providers/openrouter.js';
import {
  getSessionEventStore,
  peekProjector,
} from '../services/session/session-state-projector.js';
import { validateBoundary } from '../lib/boundary.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { logger } from '../lib/logger.js';
import { CapabilityToolError } from '../services/core/capabilities/capability-definition.js';
import { COMPUTER_READ_SENTENCES } from '../services/core/runtime-doors/runtime-read-refusals.js';

/**
 * Wire the runtime setup doors on the capability mount to the running server: the setup reads,
 * the setup work and the person's Claude sign-in list
 * (`signin-capabilities.ts`).
 */
export function wireRuntimeSettingsDoors(): void {
  setRuntimeSettingsReader(runtimeSettingsReader());
  setRuntimeSetupPort(runtimeSetupPort());
  setSigninPort(accountSigninPort());
}

/**
 * The reader the running server serves the runtime setup reads from.
 *
 * @returns The reader.
 */
function runtimeSettingsReader(): RuntimeSettingsReader {
  return {
    accountUsage: (runtime) => getAccountUsageStore()?.list(runtime) ?? null,
    foundAccounts: () => findUnregisteredClaudeFolders({ runtimes: configManager.get('runtimes') }),
    accountEligibility: readAccountEligibility,
    runtimeKeyStatus: (type) => readRuntimeKeyStatus(type),
    openCodeKeySetup: () => readOpenCodeDirectSetup(),
    doeInference: (includeProfiles) => {
      const { inference, profiles } = configManager.get('runtimes').doe;
      const names = includeProfiles ? { profileIds: Object.keys(profiles ?? {}).sort() } : {};
      // Which format DorkOS picks a model in when nothing is configured: only while
      // credits are in use here, and with no request made.
      const autoProtocol = doeCreditsInUse() ? (peekDoeCreditsPick()?.protocol ?? null) : null;
      if (!inference) return { inference: null, hasKey: false, autoProtocol, ...names };
      // The key reference stays on the server.
      const { credentialRef, credentialEndpoint: _endpoint, ...metadata } = inference;
      return { inference: metadata, hasKey: Boolean(credentialRef), autoProtocol, ...names };
    },
  };
}

/**
 * Save the DorkOS model setup. A saved key's reference is the server's own: it stays only while
 * the source is still an API key at the same endpoint.
 */
function saveInference(sent: DoeInferenceConfig): void {
  const runtimes = configManager.get('runtimes');
  const previous = runtimes.doe.inference;
  const next: DoeInferenceConfig = { ...sent };
  if (
    next.source === 'api-key' &&
    !next.credentialRef &&
    previous?.source === 'api-key' &&
    new URL(previous.endpoint).href === new URL(next.endpoint).href
  ) {
    next.credentialRef = previous.credentialRef;
    next.credentialEndpoint = previous.credentialEndpoint;
  }
  const updated = { ...runtimes, doe: { ...runtimes.doe, inference: next } };
  configManager.set('runtimes', updated);
  logConfigWrite('the DorkOS model setup', 'runtimes', runtimes, updated);
}

/**
 * The folder a Claude sign-in runs in, from server records only: the one the chat is on, or the
 * one registered under that id, and never one a person told DorkOS not to use.
 */
async function claudeLoginRoot(pin: {
  accountId?: string;
  sessionId?: string;
}): Promise<string | undefined> {
  const rows = signinAccounts();
  let root: string | undefined;
  if (pin.sessionId) {
    const runs = getRunRecord()?.store;
    const picked = runs && keptPickOf(runs, pin.sessionId);
    const bound = await resolveAccountRootForSession(pin.sessionId, picked);
    root = bound && rows.find((row) => row.path === bound)?.path;
  } else {
    root = rows.find((row) => row.accountId === pin.accountId)?.path;
  }
  return !root || isNeverUseClaudeFolder(root) ? undefined : root;
}

/** Where a saved key is kept, and nothing else the save answered. */
async function savedKey(saved: Promise<{ ref: string | null }>): Promise<{ ref: string | null }> {
  const { ref } = await saved;
  return { ref };
}

/** One key's save or check: the connect service's own no as an outcome, anything else thrown on. */
async function keyOutcome<T>(work: Promise<T>): Promise<RuntimeKeyOutcome<T>> {
  try {
    return { kind: 'done', result: await work };
  } catch (err) {
    if (!(err instanceof ConnectError)) throw err;
    return { kind: 'refused', status: err.status, said: err.message };
  }
}

/** Save an OpenRouter key; one OpenRouter would not take is an answer, not a failure. */
async function saveOpenRouterKey(key: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await storeOpenRouterKeyReference(key);
    return { ok: true };
  } catch (err) {
    if (err instanceof OpenRouterError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * The runtime setup work the running server does.
 *
 * @returns The port.
 */
function runtimeSetupPort(): RuntimeSetupPort {
  return {
    saveDoeKey: (inference, secret, profileId) =>
      keyOutcome(
        (profileId === undefined
          ? storeDoeCredential(inference, secret)
          : storeDoeCredential(inference, secret, { profileId })
        ).then(() => undefined)
      ),
    saveKey: (type, secret) => keyOutcome(savedKey(storeRuntimeCredential(type, secret))),
    saveOpenRouterKey,
    saveProviderKey: (key) => keyOutcome(savedKey(storeProviderCredential(key))),
    checkKey: (type, secret) => keyOutcome(checkRuntimeCredential(type, secret)),
    checkProviderKey: (key) => keyOutcome(checkProviderCredential(key)),
    creditsModels: async (protocol) => {
      const models = await creditsModelsFor(protocol);
      const held = heldCreditsToken();
      return {
        endpoint:
          held && creditsProtocolServed(protocol, held)
            ? creditsEndpointFor(held.endpoints, protocol)
            : null,
        models: models.map((model) => ({
          id: model.id,
          displayName: model.displayName,
          contextWindow: model.contextWindow,
          maxOutputTokens: model.maxOutputTokens,
        })),
      };
    },
    findOllama: async () => {
      const status = await detectOllama();
      const [installed, installMethod] = await Promise.all([
        assessInstalledModels(status.models),
        detectOllamaInstallMethod(),
      ]);
      return { ...status, installed, installMethod };
    },
    ollamaModels: () => assessOllamaModels(),
    startLogin: async (type, pin) => {
      let accountRoot: string | undefined;
      if (type === 'claude-code') {
        accountRoot = await claudeLoginRoot(pin);
        if (!accountRoot) return { kind: 'account-unusable' };
      } else if (pin.accountId) {
        return { kind: 'no-accounts' };
      }
      return { kind: 'done', result: await delegateRuntimeLogin(type, { accountRoot }) };
    },
    saveInference,
    checkAccountUsage: async (accountId) => {
      try {
        return { kind: 'checked', check: await probeAccount(accountId) };
      } catch (err) {
        if (err instanceof UnknownAccountError) return { kind: 'unknown-account' };
        if (err instanceof AccountUsageUnavailableError) return { kind: 'not-ready' };
        throw err;
      }
    },
    // One synchronous read-modify-write, so two dismissals in a row both stick. `setDot`, not
    // `applyConfigPatch`: a purpose-built writer moving one fixed leaf (`config-write.ts`), and the
    // leaf's only one, so it keeps its own bar and leaves a `logConfigWrite` line.
    hideFoundFolder: (folder) => {
      const plan = planDismissFoundFolder(folder, { runtimes: configManager.get('runtimes') });
      if (plan.outcome === 'not-a-candidate') return 'not-found';
      if (plan.outcome === 'save') {
        const before = configManager.get('runtimes');
        configManager.setDot('runtimes.claudeCode.dismissedFolders', plan.dismissed);
        logConfigWrite(
          'the found-folders route',
          'runtimes',
          before,
          configManager.get('runtimes')
        );
      }
      return 'hidden';
    },
  };
}

/**
 * One chat's live spine, as `GET /api/debug/sessions/{sessionId}` always
 * answered it: counts, states and ids, never the payloads, which carry text.
 *
 * @param sessionId - A chat id that parsed.
 */
async function chatSpine(sessionId: string) {
  const projector = peekProjector(sessionId);
  // `resolveSessionRuntime`, not `getSessionRuntimeType`, for the second half it
  // returns: an id nothing has bound resolves through the registry's legacy
  // inference to `claude-code`, and a room placeholder is exactly such an id
  // (DOR-1780). `bound: false` says the type is what this chat WOULD get.
  const resolution = await runtimeRegistry
    .resolveSessionRuntime(sessionId)
    .catch(() => null as { type: string; bound: boolean } | null);
  const runtime = resolution?.type ?? null;
  const lock = runtimeRegistry.has(runtime ?? '')
    ? (runtimeRegistry.get(runtime as string)?.getLockInfo(sessionId) ?? null)
    : null;
  // The `'record'`-mode rows a room-driven claude-code chat writes (DOR-784):
  // counts and the newest boundary only, since the payloads carry text.
  const recorded = getSessionEventStore()?.readAll(sessionId) ?? [];
  const byType: Record<string, number> = {};
  for (const event of recorded) byType[event.type] = (byType[event.type] ?? 0) + 1;
  return {
    sessionId,
    runtime,
    runtimeBound: resolution?.bound ?? null,
    ...(projector
      ? projector.debugCounters()
      : { lifecycle: null, seq: null, subscribers: null, waiters: null }),
    projectorLive: projector !== undefined,
    lockHeldBy: lock?.clientId ?? null,
    lockAcquiredAt: lock ? new Date(lock.acquiredAt).toISOString() : null,
    // The DTO carries the prompt itself; only the shape of the wait crosses.
    pendingInteractions: (projector?.getPendingInteractions() ?? []).map((pending) => ({
      kind: pending.type,
      toolName: 'toolName' in pending ? pending.toolName : undefined,
      startedAt: new Date(pending.startedAt).toISOString(),
      remainingMs: pending.remainingMs,
    })),
    durableEvents: { total: recorded.length, byType },
  };
}

/**
 * The reader the running server serves this computer's reads from.
 *
 * @returns The reader.
 */
export function computerReader(): ComputerReader {
  return {
    autoModeStops: autoModeStopStats,
    // The same read check as the session routes (spec `audit-trail` §3.4).
    mayReadChat: (context, chatId) =>
      readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), [chatId]).has(
        chatId
      ),
    chatSpine,
    requirements: async () => {
      // Every runtime concurrently: each probe is time-bounded, so one slow
      // runtime cannot stall the others.
      const entries = await Promise.all(
        runtimeRegistry.listRuntimes().map(async (runtime) => {
          const dependencies = await runtime.checkDependencies();
          const readiness = deriveRuntimeReadiness(runtime.type, dependencies);
          const provider = runtime.getConnectedProvider?.() ?? undefined;
          return [
            runtime.type,
            { dependencies, ...readiness, ...(provider ? { provider } : {}) },
          ] as const;
        })
      );
      return { runtimes: Object.fromEntries(entries) };
    },
    memory: memoryProviderStatus,
    shellCheck: shellCheckStatus,
    // A person's switches at this computer, behind the `this-computer` bar (DOR-4978).
    continueWithoutShellCheck: continueWithoutCheck,
    ...loadGateForPerson(machineLoadGate),
    recordSwitch: recordAudit,
    keepAwake: () => keepAwakeService.status(),
    gitStatus: async (dir) => {
      try {
        return await getGitStatus(dir ? await validateBoundary(dir) : DEFAULT_CWD);
      } catch (err) {
        const refused = boundaryToolError(err);
        if (refused) throw refused;
        // As the hand route did: the folder goes to the log, never into the answer.
        logger.error('[git] GET /status failed', { err, dir });
        throw new CapabilityToolError({
          code: 'GIT_STATUS_FAILED',
          error: COMPUTER_READ_SENTENCES.gitFailed,
        });
      }
    },
    openRouterSignIn: (state) => openRouterOAuthStore.status(state),
  };
}
