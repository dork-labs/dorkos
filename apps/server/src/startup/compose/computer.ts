/**
 * Computer-side startup steps (spec `computer-side-starts-alone` §7.1, I6):
 * what runs turns on this computer, composed by `index.ts` `start()` and by
 * `harness-boot.ts` instead of each keeping its own copy.
 *
 * Each step takes what it reads from the space side as an argument, which
 * `space.ts` builds in the full server. The computer entry composes these and
 * nothing else from the full server's boot (spec §7.3, E3b), so this module's
 * import graph is the entry's: no `core/auth` and no `routes/` may be on it
 * (`__tests__/computer-entry-imports.test.ts`). The session step still wires
 * space-side services beside the computer's, so it lives in `session-step.ts`
 * until C23b splits it.
 *
 * @module startup/compose/computer
 */
import { registerClaudeCodeFacts } from '../register-claude-code-facts.js';
import { applyClaudeAccountChange } from '../../services/runtimes/claude-code/account-switch.js';
import type { Db } from '@dorkos/db';
import { configManager } from '../../services/core/config-manager.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { logger } from '../../lib/logger.js';
import { setGitGuardRoots } from '../../services/core/agent-identity/may-run-git.js';
import { resolveAgentsDirectory } from '../../lib/agents-home.js';
import { aggregateSessionList } from '../../services/session/catalog/aggregate-session-list.js';
import { markRunsShutdown } from '../../services/runs/index.js';
import { fillPauseSet, type PauseEntry } from '../../services/session/turn-port/index.js';
import {
  createWorkspaceSubsystem,
  resolveWorkspaceRoot,
  setWorkspaceManager,
  setWorkspaceApprovals,
  setWorkspaceRoot,
  type WorkspaceReconcilerLifecycle,
} from '../../services/workspace/index.js';
import type { AgentFactsPort } from '@dorkos/shared/agent-facts';
import { setBrowserFacts } from '../../services/browser/agent-facts.js';
import { setGitGuard } from '../../services/core/git-status.js';
import { setDiffFacts } from '../../services/diff/agent-facts.js';
import { setRuntimeFacts } from '../../services/runtimes/agent-facts.js';
import { setSessionAgentFacts } from '../../services/session/turn-port/agent-facts.js';
import { setWorkspaceFacts } from '../../services/workspace/agent-facts.js';
import { setHarnessPackageFacts } from '../../services/harness/agent-facts.js';
import type { ServerRefs } from '../server-refs.js';

/**
 * Register Claude Code's folder facts. First, before any step that could check
 * a path or start a turn (DOR-4928): until these are registered the
 * protected-path policy refuses every path and turn code honours no agent
 * file's runtime.
 */
export function registerComputerFacts(): void {
  registerClaudeCodeFacts();
}

/**
 * Fill every computer-side agent facts slot with one port (spec §5.3), and
 * hand the harness its package reads. The full server passes its own port
 * (`startup/agent-facts.ts`); the computer entry passes the space side's.
 *
 * @param facts - The agent facts port.
 */
export function fillAgentFacts(facts: AgentFactsPort): void {
  setRuntimeFacts(facts);
  setSessionAgentFacts(facts);
  setWorkspaceFacts(facts);
  setDiffFacts(facts);
  setGitGuard((dir) => facts.mayRunGit(dir));
  setBrowserFacts(facts);
  setHarnessPackageFacts(facts);
}

/**
 * Fill this computer's pause set with the space's pauses in force (spec
 * `computer-side-starts-alone` §5.6, Security condition 2). Before any runtime
 * or dispatcher starts, so a pause that outlived a restart holds from the
 * first turn; messages it holds stay queued.
 *
 * @param entries - Every pause in force, as the space holds them.
 */
export function holdPausesHere(entries: readonly PauseEntry[]): void {
  fillPauseSet(entries);
}

/**
 * The computer's half of a Claude account change: re-derive the caches and
 * close the warm processes the change invalidates. The space side calls it
 * after an account write lands (`space.ts` `wireClaudeAccountApplier`).
 */
export function onClaudeAccountChanged(): void {
  void applyClaudeAccountChange();
}

/**
 * The computer's half of shutdown's messaging stop: every turn still running
 * ends `shutdown` on its run while SQLite is open (spec `turns-survive-restarts`
 * §4.4): DorkOS ended it, and says so. The space side runs it last
 * (`space.ts` `stopAgentMessages`).
 */
export function stopRuns(): void {
  markRunsShutdown();
}

/**
 * Register the workspace root and, when the managed layer is on, start the
 * workspace subsystem (DOR-84) under `lifecycle`, which shutdown disposes.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - The database and the data directory.
 * @param lifecycle - Owns the reconciler from here until shutdown.
 */
export async function startWorkspaces(
  refs: ServerRefs,
  built: { db: Db; dorkHome: string },
  lifecycle: WorkspaceReconcilerLifecycle
): Promise<void> {
  const { db, dorkHome } = built;
  // Workspace subsystem (DOR-84) — server-managed isolated workspaces. Sessions
  // bind via cwd; the manager allocates collision-free port blocks and owns the
  // lifecycle. Attached sessions are resolved from the runtime's session list.
  const workspaceConfig = configManager.get('workspace');
  // The adoption scan reads the root directly, so it is registered whether or
  // not the managed layer is enabled: which checkouts exist on disk is true
  // either way, and that honesty is the whole point of the /workspaces page.
  setWorkspaceRoot(resolveWorkspaceRoot({ dorkHome, config: workspaceConfig }));
  // The folders the git kill switch never runs git in besides the data
  // directory (DOR-3343). Config can move both out of it, so they are read per call.
  setGitGuardRoots(() => [
    resolveWorkspaceRoot({ dorkHome, config: configManager.get('workspace') }),
    resolveAgentsDirectory(configManager.get('agents').defaultDirectory),
  ]);
  if (workspaceConfig.enabled) {
    const {
      service: workspaceService,
      reconciler: workspaceReconciler,
      store: workspaceStore,
    } = createWorkspaceSubsystem({
      db,
      dorkHome,
      config: workspaceConfig,
      listAttachedSessions: async (workspacePath) => {
        try {
          // Aggregate across every registered runtime (ADR-0310) — a workspace
          // may hold Codex or OpenCode sessions, not just the default runtime's.
          const { sessions } = await aggregateSessionList({
            runtimes: runtimeRegistry.listRuntimes(),
            projectDir: workspacePath,
          });
          return sessions.map((s) => ({
            sessionId: s.id,
            cwd: s.cwd ?? workspacePath,
            title: s.title,
          }));
        } catch {
          return [];
        }
      },
    });
    refs.managedWorkspaces = workspaceStore;
    setWorkspaceManager(workspaceService);
    // A new workspace's card is raised through the marketplace's confirmation
    // provider, composed later in boot (DOR-2335).
    setWorkspaceApprovals(() => refs.templateConfirmationProvider);
    // A clone staged by a server that stopped before deciding about it is
    // never adopted: it goes before anything else can stage (DOR-2335).
    const staleClones = await workspaceService.sweepStaging();
    if (staleClones > 0)
      logger.info(`[Workspace] cleared ${staleClones} unfinished staged clone(s)`);
    lifecycle.start(workspaceReconciler);
    logger.info('[Workspace] WorkspaceManager registered');
  }
}
