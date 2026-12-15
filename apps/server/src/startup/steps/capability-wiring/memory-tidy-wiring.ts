/**
 * Start the memory tidy (DOR-4308) and hand its doors their deps.
 *
 * The service lives in the server core because only the core may write a
 * note's stamp and only the core can see every agent's memory. It is a timer
 * inside the server, not a new process.
 *
 * **It ships off for every agent** until the pilot ends: an agent a person set
 * to `dry-run` or `on` on its Memory page (`memory.tidy_mode`) takes part; every
 * other agent keeps `off`, the default here. The inbox and the 85% notice work either way.
 *
 * @module startup/steps/capability-wiring/memory-tidy-wiring
 */
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { MemoryTidyMode } from '@dorkos/shared/memory-tidy';

import { ownTurnRunning } from '../../../services/heartbeats/beat-launch.js';
import { getAccountUsageStore } from '../../../services/core/usage/current-usage-store.js';
import { createClaudeOneShot } from '../../../services/runtimes/claude-code/one-shot/one-shot-completion.js';
import { turnPort } from '../../../services/runs/index.js';
import { projectOfFolder } from '../../../services/core/usage/account-eligibility.js';
import { resolveClaudeCredentialEnv } from '../../../services/core/credential-env.js';
import { sweepSecretText } from '../../../services/record/audit/audit-redaction.js';
import { setNoteSecretSweep } from '../../../services/memory/note-scan.js';
import type { MemoryTidyDeps } from '../../../services/memory/tidy/tidy-capabilities.js';
import {
  readTidyMode,
  setMemoryTidyRequester,
} from '../../../services/memory/tidy/tidy-requests.js';
import {
  createMemoryTidyService,
  type TidyServiceAgent,
} from '../../../services/memory/tidy/tidy-service.js';

/** A mode, when a person chose one, spread onto an agent. */
function withMode(mode: MemoryTidyMode | undefined): { mode?: MemoryTidyMode } {
  return mode ? { mode } : {};
}

/** The default for an agent with no tidy setting of its own, until the pilot ends. */
export const MEMORY_TIDY_DEFAULT_MODE: MemoryTidyMode = 'off';

/** An account this full is left alone (the team's usage rule). */
const ACCOUNT_BUSY_PCT = 80;

/** The slice of the agent registry the tidy reads. */
interface TidyRegistry {
  get(agentId: string): AgentManifest | undefined;
  getByPath(projectPath: string): AgentManifest | undefined;
  getProjectPath(agentId: string): string | undefined;
  listWithPaths(): Array<{ id: string; projectPath: string }>;
}

/**
 * Build and start the tidy, install it as `memory_write`'s requester, and
 * return its doors' deps.
 *
 * @param registry - The agent registry, once it exists.
 */
export function memoryTidyDepsFor(registry: () => TidyRegistry | undefined): {
  memoryTidyDeps: MemoryTidyDeps;
} {
  // The write-time scan reads secrets with the audit log's own sweep (DOR-4310).
  setNoteSecretSweep(sweepSecretText);
  const oneShot = createClaudeOneShot({
    projectOf: projectOfFolder,
    credentialEnv: () => resolveClaudeCredentialEnv(),
  });
  const toAgent = (manifest: AgentManifest | undefined, path: string | undefined) =>
    manifest && path
      ? ({
          id: manifest.id,
          path,
          runtime: manifest.runtime,
          ...(manifest.account ? { account: manifest.account } : {}),
          ...withMode(readTidyMode(path)),
        } satisfies TidyServiceAgent)
      : undefined;
  const agentById = (agentId: string) =>
    toAgent(registry()?.get(agentId), registry()?.getProjectPath(agentId));
  const service = createMemoryTidyService({
    agents: () =>
      (registry()?.listWithPaths() ?? []).flatMap((entry) => {
        const agent = toAgent(registry()?.get(entry.id), entry.projectPath);
        return agent ? [agent] : [];
      }),
    agentByPath: (agentPath) => toAgent(registry()?.getByPath(agentPath), agentPath),
    isBusy: (agentId) => {
      const port = turnPort();
      return port ? ownTurnRunning(port, agentId) : false;
    },
    accountBusy: (agent) => {
      const usage = getAccountUsageStore()?.peek('claude-code', [agent.account ?? 'default'])[0];
      return (usage?.windows ?? []).some((window) => (window.usedPct ?? 0) >= ACCOUNT_BUSY_PCT);
    },
    model: async (req) => ({ text: (await oneShot(req)).text }),
    defaultMode: MEMORY_TIDY_DEFAULT_MODE,
  });
  setMemoryTidyRequester(service);
  service.start();
  return { memoryTidyDeps: { service, agentById } };
}
