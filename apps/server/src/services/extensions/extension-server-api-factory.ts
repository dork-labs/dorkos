/**
 * Factory for building a {@link DataProviderContext} per server-side extension.
 *
 * Each extension gets isolated secrets, scoped storage, interval scheduling
 * with a 5-second floor, namespaced SSE event emission via {@link eventFanOut},
 * the DorkOS data directory, read access to the agent accounts DorkOS knows
 * with the account advisor seam (spec `claude-account-fleet` §6 X1-X3), and the
 * projects core knows, scoped to the extension (spec `flow-multiproject` §6.1).
 *
 * @module services/extensions/extension-server-api-factory
 */
import { z } from 'zod';
import {
  AgentSendError,
  type AccountSummary,
  type AccountsApi,
  type AgentApi,
  type DataProviderContext,
  type InboxApi,
} from '@dorkos/extension-api/server';
import { LEDGER_RUNTIMES, type LedgerRuntime } from '@dorkos/shared/account-usage';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { ExtensionSecretStore } from '../../lib/secret-store/extension-secrets.js';
import { ExtensionSettingsStore } from './settings/extension-settings.js';
import { eventFanOut } from '../core/event-fan-out.js';
import type { HostConnectionsApi } from './connections/extension-connections-ctx.js';
import type { WakesApi } from '@dorkos/extension-api/server';
import { stoppedGuard } from './wakes/extension-wakes.js';
import { registerAccountAdvisor, toExtensionAccountUsage } from '../core/usage/account-advisor.js';
import { getAccountUsageStore } from '../core/usage/current-usage-store.js';
import { recordContinuation } from '../core/usage/session-continuation.js';
import { createProjectsApi } from '../projects/extension-projects-api.js';
import { getStartWorkService } from './start-work.js';
import { getAgentSendService } from './agent-send/agent-send.js';
import { projectRegistry } from '../projects/project-registry.js';
import {
  createInboxApi,
  createProjectSettingsReader,
  createRequirePerson,
} from './inbox/extension-inbox-context.js';
import fs from 'fs/promises';
import { mkdirSync } from 'fs';
import path from 'path';
import { logger } from '../../lib/logger.js';
import { createToolBinding, type ToolBinding } from './agent-tools/tool-binding.js';
import type { ExtensionToolCheck } from '@dorkos/extension-api/tool-check';
import { isolatedFilesDir } from './isolation/grants.js';
import { createPersonRecordApi, outsidePersonRequest } from './person-record/person-record.js';
import { gateInboxByPlace } from './inbox/inbox-place-gate.js';

/** Minimum scheduling interval in seconds (prevents tight loops). */
const MIN_INTERVAL_SECONDS = 5;

const ContinuationSchema = z.object({
  sourceSessionId: z.string().min(1),
  to: z.object({
    sessionId: z.string().min(1),
    runtime: z.string().min(1),
    accountId: z.string().min(1),
  }),
});

function isLedgerRuntime(runtime: string): runtime is LedgerRuntime {
  return (LEDGER_RUNTIMES as readonly string[]).includes(runtime);
}

/**
 * Build one extension's {@link AccountsApi}. Every listener and advisor it
 * registers is tracked, so `release` removes them when the extension shuts
 * down or reloads, whether or not its own cleanup did.
 *
 * After `release` the API is closed: `onUsage` and `registerAdvisor` throw and
 * register nothing, and `markContinued` rejects. A shut-down or replaced
 * instance can still have work in flight (a `.then(() => registerAdvisor(…))`
 * that resolves after the reload), and that late call must never leak a
 * listener or replace the new instance's advisor. `list` and `usage` keep
 * answering; they only read.
 */
function createAccountsApi(extensionId: string): { accounts: AccountsApi; release: () => void } {
  const releases = new Set<() => void>();
  let released = false;

  function assertOpen(method: string): void {
    if (released) {
      throw new Error(
        `accounts.${method} was called after the extension "${extensionId}" shut down or reloaded.`
      );
    }
  }

  function track(remove: () => void): () => void {
    let removed = false;
    const once = () => {
      if (removed) return;
      removed = true;
      releases.delete(once);
      remove();
    };
    releases.add(once);
    return once;
  }

  const accounts: AccountsApi = {
    async list(): Promise<AccountSummary[]> {
      const store = getAccountUsageStore();
      if (!store) return [];
      return store.listAccounts().map((a) => ({
        runtime: a.runtime,
        id: a.id,
        label: a.label,
        color: a.color,
        implicit: a.implicit,
      }));
    },
    async usage(runtime) {
      const store = getAccountUsageStore();
      if (!store) return [];
      if (runtime !== undefined && !isLedgerRuntime(runtime)) return [];
      return (runtime === undefined ? store.list() : store.list(runtime)).map(
        toExtensionAccountUsage
      );
    },
    onUsage(listener) {
      assertOpen('onUsage');
      if (typeof listener !== 'function') {
        throw new TypeError('accounts.onUsage needs a listener function.');
      }
      const store = getAccountUsageStore();
      if (!store) {
        logger.debug(`[ext:${extensionId}] account usage is not available; onUsage is inert`);
        return () => {};
      }
      return track(store.onChange((usage) => listener(toExtensionAccountUsage(usage))));
    },
    async markContinued(sourceSessionId, to) {
      assertOpen('markContinued');
      const parsed = ContinuationSchema.safeParse({ sourceSessionId, to });
      if (!parsed.success) {
        throw new TypeError(
          'accounts.markContinued needs a source session id and { sessionId, runtime, accountId }.'
        );
      }
      await recordContinuation(extensionId, parsed.data.sourceSessionId, parsed.data.to);
    },
    registerAdvisor(advisor) {
      assertOpen('registerAdvisor');
      return track(registerAccountAdvisor(extensionId, advisor));
    },
  };

  return {
    accounts,
    release: () => {
      released = true;
      for (const remove of [...releases]) {
        try {
          remove();
        } catch (err) {
          logger.warn(`[ext:${extensionId}] releasing an account listener failed:`, err);
        }
      }
    },
  };
}

/**
 * Build one extension's {@link AgentApi}: `send` through the agent-send seam,
 * and `subscribe` with every listener tracked, so `release` removes them when
 * the extension shuts down or reloads, whether or not its own cleanup did.
 * After `release`, `subscribe` throws and registers nothing, for the same
 * reason {@link createAccountsApi}'s listeners do.
 *
 * No manifest capability gates it, on the same terms as `ctx.sessions.start`:
 * the server half is code the person already chose to run, and a declaration
 * it writes about itself would hold nothing back.
 */
function createAgentApi(extensionId: string): { agent: AgentApi; release: () => void } {
  const releases = new Set<() => void>();
  let released = false;
  const agent: AgentApi = {
    async send(input) {
      // A shut-down instance sends nothing: the message would run after the
      // extension that sent it was stopped.
      if (released) {
        throw new AgentSendError(
          'stopped',
          'This extension was stopped, so it cannot send messages. Reload it to try again.'
        );
      }
      const service = getAgentSendService();
      if (!service) {
        throw new AgentSendError(
          'unavailable',
          'DorkOS cannot send messages yet. Try again in a moment.'
        );
      }
      // The agent it starts acts for itself, not for a person whose request
      // to this extension happens to be open (DOR-4301).
      return outsidePersonRequest(() => service.send(extensionId, input));
    },
    subscribe(listener) {
      if (released) {
        throw new Error(
          `agent.subscribe was called after the extension "${extensionId}" shut down or reloaded.`
        );
      }
      if (typeof listener !== 'function') {
        throw new TypeError('agent.subscribe needs a listener function.');
      }
      const service = getAgentSendService();
      if (!service) {
        logger.debug(`[ext:${extensionId}] agent messaging is not available; subscribe is inert`);
        return () => {};
      }
      const remove = service.subscribe(extensionId, listener);
      let removed = false;
      const once = () => {
        if (removed) return;
        removed = true;
        releases.delete(once);
        remove();
      };
      releases.add(once);
      return once;
    },
  };
  return {
    agent,
    release: () => {
      released = true;
      for (const remove of [...releases]) remove();
    },
  };
}

/** Dependencies required to build a {@link DataProviderContext}. */
export interface CreateContextDeps {
  extensionId: string;
  extensionDir: string;
  dorkHome: string;
  /** The manifest name, which inbox rows, pushes and the person bar say. Defaults to the id. */
  extensionName?: string;
  /**
   * Discovery's decision on each tool the manifest declares
   * (`checkDeclaredTools`), which `ctx.tools.handle` binds against. Omitted
   * means the extension declares none, and every `handle` call is refused.
   */
  toolChecks?: readonly ExtensionToolCheck[];
  /**
   * `ctx.connections`, which only the host of an isolated extension that
   * declares connections passes (DOR-3547). Omitted means the ctx has none.
   */
  connections?: HostConnectionsApi;
  /**
   * `ctx.wakes`, which only the host of an isolated extension that declares
   * `allow.wakes` passes (spec `one-wake-and-watchers` §7). Omitted means none.
   */
  wakes?: WakesApi;
  /**
   * The manifest's `contributions` (DOR-4282). `ctx.inbox` exists only when it
   * declares `inbox: true`; every server start passes it. Omitted means the
   * ctx declares nothing, so the inbox refuses every call (fail-closed).
   */
  contributions?: Record<string, boolean>;
  /**
   * The places a person allowed this app now, read from DorkOS's stored
   * approval on every `ctx.inbox` call (DOR-4282), so a yes given while it
   * runs takes effect without a restart. A declared inbox works only while
   * this includes `inbox`; omitted allows nothing (fail-closed).
   */
  allowedPlaces?: () => readonly string[];
  /**
   * The inbox to gate in place of DorkOS's own. Only tests pass one; the
   * place gate above wraps it the same way.
   */
  inbox?: InboxApi;
}

/**
 * Build a {@link DataProviderContext} for a server-side extension.
 *
 * Each extension gets its own isolated context with:
 * - Scoped encrypted secret store
 * - Persistent JSON storage with atomic writes (tmp + rename)
 * - Interval-based scheduler with a 5-second minimum floor
 * - SSE event emitter via EventFanOut with `ext:{id}:{event}` namespace
 * - The resolved DorkOS data directory (`dorkHome`)
 * - `filesDir`: the one folder the extension writes to, created here
 * - `accounts`: the agent accounts, their usage, and the account advisor seam
 * - `projects`: the projects core knows, scoped to this extension
 * - `inbox`: decisions in the Activity inbox (spec `flow-multiproject` §7)
 * - `requirePerson`: the person bar for the extension's own routes
 * - `projectSettings`: per-project settings only a person writes, read-only here
 * - `sessions`: start work in a new chat by the extension's own rules (§7.7)
 * - `agent`: send one of the person's agents a message, held while it is busy,
 *   and hear what became of it (DOR-2683)
 * - `tools`: bind the handlers for the tools the manifest declares (DOR-2685);
 *   the returned `tools` binding is sealed by the lifecycle once `register()`
 *   finishes
 *
 * @param deps - Extension identity and directory info
 * @returns The context, a function to retrieve scheduled cleanup functions, and
 *   `releaseListeners`, which removes every usage listener, advisor and project
 *   change listener the extension registered (called on shutdown and reload)
 */
export function createDataProviderContext(deps: CreateContextDeps): {
  ctx: DataProviderContext;
  getScheduledCleanups: () => Array<() => void>;
  releaseListeners: () => void;
  dispose: () => void;
  tools: ToolBinding;
} {
  const scheduledCleanups: Array<() => void> = [];
  const { extensionId, extensionDir, dorkHome } = deps;
  // Set when this instance was given up on (its `register()` never finished):
  // whatever it still does afterwards must start nothing (see `dispose`).
  let disposed = false;
  let toldDisposed = false;
  // Cancels any read still in flight once this instance is given up on (C2).
  const stopReads = new AbortController();
  const inert = (what: string): (() => void) => {
    if (!toldDisposed) {
      toldDisposed = true;
      logger.warn(
        `[ext:${extensionId}] ${what} was called after DorkOS stopped waiting for this ` +
          `extension to start; it does nothing. Reload the extension to try again.`
      );
    }
    return () => undefined;
  };

  const secrets = new ExtensionSecretStore(extensionId, dorkHome);
  const settings = new ExtensionSettingsStore(dorkHome, extensionId);

  const dataPath = path.join(dorkHome, 'extension-data', extensionId, 'data.json');

  // The one folder the extension writes to. The same helper names the folder
  // an isolated child is granted write access to, so the two cannot drift.
  // Made here (synchronously) so it exists before register() runs.
  const filesDir = isolatedFilesDir(dorkHome, extensionId);
  try {
    mkdirSync(filesDir, { recursive: true });
  } catch (err) {
    logger.warn(`[ext:${extensionId}] couldn't create its files folder:`, err);
  }

  const storage = {
    async loadData<T = unknown>(): Promise<T | null> {
      try {
        const raw = await fs.readFile(dataPath, 'utf-8');
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    async saveData<T = unknown>(data: T): Promise<void> {
      await writeFileAtomic(dataPath, JSON.stringify(data, null, 2));
    },
  };

  function schedule(intervalSeconds: number, fn: () => Promise<void>): () => void {
    if (disposed) return inert('ctx.schedule');
    const clamped = Math.max(intervalSeconds, MIN_INTERVAL_SECONDS);
    const interval = setInterval(() => {
      fn().catch((err) => {
        logger.error(`[ext:${extensionId}] Scheduled task error:`, err);
      });
    }, clamped * 1000);
    const cancel = () => clearInterval(interval);
    scheduledCleanups.push(cancel);
    return cancel;
  }

  function emit(event: string, data: unknown): void {
    // An extension's own event, never a room event (`ext:` prefix), so every
    // stream gets it, as before; the audience is named only because the name
    // is built at run time.
    eventFanOut.broadcast(`ext:${extensionId}:${event}`, data, () => true);
  }

  const extensionName = deps.extensionName ?? extensionId;
  const { accounts, release: releaseAccounts } = createAccountsApi(extensionId);
  const { projects, release: releaseProjects } = createProjectsApi(extensionId, projectRegistry);
  const { inbox, release: releaseInbox } = deps.inbox
    ? { inbox: deps.inbox, release: () => undefined }
    : createInboxApi(extensionId, extensionName);
  const { projectSettings, release: releaseProjectSettings } = createProjectSettingsReader(
    extensionId,
    dorkHome
  );
  const { agent, release: releaseAgent } = createAgentApi(extensionId);
  const tools = createToolBinding(extensionId, deps.toolChecks ?? []);

  // Every way this instance can start something that outlives the call.
  const guardedAccounts = accounts && {
    ...accounts,
    onUsage: (listener: Parameters<typeof accounts.onUsage>[0]) =>
      disposed ? inert('accounts.onUsage') : accounts.onUsage(listener),
    registerAdvisor: (advisor: Parameters<typeof accounts.registerAdvisor>[0]) =>
      disposed ? inert('accounts.registerAdvisor') : accounts.registerAdvisor(advisor),
  };
  const guardedProjects = {
    ...projects,
    onChange: (listener: Parameters<typeof projects.onChange>[0]) =>
      disposed ? inert('projects.onChange') : projects.onChange(listener),
  };
  // Fail-closed: no map, or a map without `inbox: true`, gets no inbox; a
  // declared one works only while the person's yes covers it (DOR-4282).
  const gated = gateInboxByPlace(inbox, {
    extensionId,
    declared: deps.contributions?.inbox === true,
    allowed: () => deps.allowedPlaces?.().includes('inbox') === true,
  });
  const guardedInbox: InboxApi = {
    ...gated,
    onAction: (handler) => (disposed ? inert('inbox.onAction') : gated.onAction(handler)),
  };
  const guardedAgent: AgentApi = {
    // A given-up instance sends nothing: the message would run after the
    // extension that sent it was stopped.
    send: async (input) => {
      if (disposed) {
        inert('agent.send');
        throw new AgentSendError(
          'stopped',
          'This extension was stopped before it finished starting, so it cannot send messages. Reload it to try again.'
        );
      }
      return agent.send(input);
    },
    subscribe: (listener) => (disposed ? inert('agent.subscribe') : agent.subscribe(listener)),
  };
  const guardedProjectSettings = {
    ...projectSettings,
    onChange: (listener: Parameters<typeof projectSettings.onChange>[0]) =>
      disposed ? inert('projectSettings.onChange') : projectSettings.onChange(listener),
  };

  const ctx: DataProviderContext = {
    secrets,
    settings,
    storage,
    schedule,
    emit,
    extensionId,
    extensionDir,
    dorkHome,
    filesDir,
    accounts: guardedAccounts,
    projects: guardedProjects,
    inbox: guardedInbox,
    requirePerson: createRequirePerson(extensionId, extensionName),
    projectSettings: guardedProjectSettings,
    sessions: {
      start: async (input) => {
        // A given-up instance starts nothing: a chat it started would outlive
        // it, which is exactly what `dispose` exists to stop.
        if (disposed) {
          inert('sessions.start');
          throw new Error(
            'This extension was stopped before it finished starting, so it cannot start chats. Reload it to try again.'
          );
        }
        const service = getStartWorkService();
        if (!service) throw new Error('DorkOS cannot start chats yet. Try again in a moment.');
        return outsidePersonRequest(() => service.start(extensionId, input, 'ctx'));
      },
    },
    agent: guardedAgent,
    tools: tools.api,
    personRecord: createPersonRecordApi(extensionId),
    // A given-up instance reads nothing: the read would outlive the extension.
    ...(deps.connections && {
      connections: {
        read: (operation: string, params?: Record<string, unknown>) =>
          disposed
            ? Promise.reject(new Error('This extension was stopped, so it cannot read apps.'))
            : deps.connections!.read(operation, params, stopReads.signal),
        status: () => deps.connections!.status(),
      },
    }),
    // A given-up instance makes and fires no watch.
    ...(deps.wakes && { wakes: stoppedGuard(deps.wakes, () => disposed) }),
  };

  const releaseListeners = () => {
    releaseAccounts();
    releaseProjects();
    releaseInbox();
    releaseProjectSettings();
    releaseAgent();
  };

  return {
    ctx,
    getScheduledCleanups: () => [...scheduledCleanups],
    releaseListeners,
    tools,
    /**
     * Give up on this instance: cancel what it scheduled, release what it
     * registered, and make every later `schedule` or listener registration a
     * no-op (logged once). For a `register()` DorkOS stopped waiting for, which
     * may still run on in the background (`extension-server-lifecycle.ts`).
     */
    dispose: () => {
      disposed = true;
      stopReads.abort();
      // A given-up instance never offers tools, whatever it binds later.
      tools.close();
      for (const cancel of scheduledCleanups.splice(0)) {
        try {
          cancel();
        } catch {
          /* swallow cancellation errors */
        }
      }
      releaseListeners();
    },
  };
}
