import { homeOf, readHomeManifest } from '@dorkos/shared/agent-facts';
import { logger } from '../../../lib/logger.js';
import { claudeCodeFacts } from '../resolution/claude-code-facts.js';
import { sessionAgentFacts } from '../turn-port/agent-facts.js';

/**
 * Choose the runtime type for a newly-created session.
 *
 * Priority: explicit `body.runtime` hint > agent-manifest `runtime` field
 * (read from the HOME the verified agent path or the cwd resolves to — never
 * from a `.dork/` a worktree or checkout carries, spec `agent-home-desk` I1) >
 * server default runtime type.
 *
 * Subsequent `POST /:id/messages` calls for the same `sessionId` do NOT
 * re-run this — `persistSessionRuntime` is first-write-wins, so the row
 * set by the first call is authoritative.
 *
 * The runtime is chosen FIRST because the other two execution defaults hang off
 * it: which model and effort a new session starts with is a per-runtime question
 * (`services/session/resolution/resolve-session-defaults.ts`), answered against the runtime
 * this returns, and seeded onto the same first write.
 *
 * Exported for `session_start`, which has to know the runtime BEFORE it
 * dispatches: whether the account it was handed means anything, and which
 * runtime's settings row takes its model and mode, both hang off it.
 *
 * @param opts - The caller's explicit hint, and the agent path or cwd whose
 *   home may name a runtime.
 * @param registry - The caller's runtime placement and lookup port.
 * @returns The runtime type to bind the new session to.
 */
export async function chooseRuntimeForNewSession(
  opts: { runtimeHint?: string; agentPath?: string; cwd?: string },
  registry: {
    computerRuntimeForAgentPath(path: string): string | undefined;
    has(type: string): boolean;
    getDefaultType(): string;
  }
): Promise<string> {
  const placement = registry.computerRuntimeForAgentPath(opts.agentPath ?? opts.cwd ?? '');
  if (placement) {
    if (opts.runtimeHint && opts.runtimeHint !== placement)
      throw new Error('COMPUTER_RUNTIME_MISMATCH');
    return placement;
  }
  if (opts.runtimeHint) return opts.runtimeHint;

  // Look for an agent manifest in the home the agentPath or cwd resolves to;
  // a folder that is no agent's home reads nothing. Fall back silently when no
  // manifest exists or the read fails — a missing manifest is not an error on
  // the hot path.
  const manifestDir = homeOf(sessionAgentFacts().home(opts.agentPath ?? opts.cwd));
  if (manifestDir) {
    try {
      const manifest = await readHomeManifest(manifestDir);
      // The manifest names a runtime PREFERENCE — honor it only when that
      // runtime is registered in this process. Unlike the explicit body hint
      // (which 400s when unknown), an unregistered manifest runtime soft-falls
      // back to the default: the test-mode server (DORKOS_TEST_RUNTIME=true)
      // registers ONLY 'test-mode' while every manifest on disk says
      // 'claude-code' (the AgentRuntime enum has no test-mode member), so
      // without this guard no agent-seeded session can ever start there.
      // A runtime the agent itself changed waits for a person (DOR-3068 M3).
      const runtime = claudeCodeFacts().runtimeUnlessHeld(manifest, manifestDir);
      if (manifest?.runtime && !runtime) {
        logger.warn('[POST /messages] manifest runtime is held; using default', {
          manifestDir,
          defaultRuntime: registry.getDefaultType(),
        });
      }
      if (runtime) {
        if (registry.has(runtime)) return runtime;
        logger.info('[POST /messages] manifest runtime not registered; using default', {
          manifestRuntime: runtime,
          defaultRuntime: registry.getDefaultType(),
          manifestDir,
        });
      }
    } catch {
      // Fall through to default
    }
  }

  return registry.getDefaultType();
}
