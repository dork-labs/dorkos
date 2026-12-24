/**
 * The shell guard as one launch registers it (DOR-3300), kept apart so the launch stays short.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-guard-launch
 */
import type { HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { expandTilde } from '../../../../lib/boundary.js';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { logger } from '../../../../lib/logger.js';
import { createShellRefusalRecorder, type AuditToolHookOptions } from '../audit-tool-hooks.js';
import { resolveClaudeRootSet } from '../claude-config-dir.js';
import type { CeilingedMode } from '../turn-permission.js';
import { heldShellFolders, type FolderHold } from '../folder-settings/dev-link-deny.js';
import { failClosed } from '../tool-gate/mcp-tool-guards.js';
import { goingOnWithoutCheck, guardHost } from './guard-service.js';
import type { ShellGuardRoots } from './shell-check.js';
import { createShellPathGuardHook } from './shell-path-guard.js';

/** What a launch knows that the guard needs. */
export interface ShellGuardLaunch {
  /** The turn's working folder. */
  cwd: string;
  /** The launch's Claude Code account folder. */
  accountRoot: string;
  /** The environment the launch's shell starts with. */
  env: Readonly<Record<string, string | undefined>>;
  /** The agent registry, when this runtime has one. */
  registry?: Partial<Pick<AgentRegistryPort, 'listWithPaths'>> | null;
  /** The agent's home, when a person opened it to this agent's own shell. */
  openHome?: string;
  /** The session and turn a refusal is recorded against. */
  audit: AuditToolHookOptions;
  /** The turn's agent's home, when it runs as one, for the folders a held turn may not write. */
  agentHome?: string;
}

/**
 * The folders one launch's shell guard checks a command against, read at call time, so a warm
 * process sees an agent registered after it started.
 *
 * @param launch - What this launch knows.
 * @internal Exported for testing.
 */
export function launchShellRoots(
  launch: Pick<ShellGuardLaunch, 'cwd' | 'accountRoot' | 'env' | 'registry' | 'openHome'>
): ShellGuardRoots {
  const { cwd, accountRoot, env, registry, openHome } = launch;
  return {
    cwd,
    dorkHome: resolveDorkHome(),
    home: expandTilde('~'),
    accounts: [...new Set([accountRoot, ...resolveClaudeRootSet()])],
    env,
    agentHomes: () => registry?.listWithPaths?.().map((agent) => agent.projectPath) ?? [],
    ...(openHome ? { openHome } : {}),
    // The whole protected-files list, as on OpenCode and Doe: Claude Code's own deny rules don't
    // bind its shell (Security M9, DOR-3819).
    protectedWrites: true,
    // A write target the guard can't read exactly is refused (DOR-5469).
    unclearRefuses: true,
    shell: launchShell(env),
  };
}

/**
 * {@link launchShellRoots}, plus the folders this turn may not write while it is held (DOR-5023):
 * held and the folders are read at each call, under the launch id and the session's runtime id,
 * so a mark that lands mid-turn under either counts from the next command.
 *
 * @param session - The session's ceilings and its runtime id once known.
 * @param launch - What this launch knows.
 * @param held - What held this launch already, which holds it still.
 * @internal Exported for testing.
 */
export async function heldLaunchShellRoots(
  session: Parameters<typeof heldShellFolders>[0]['session'] & { sdkSessionId?: string },
  launch: ShellGuardLaunch,
  held?: FolderHold
): Promise<ShellGuardRoots> {
  const roots = launchShellRoots(launch);
  const heldFolders = await heldShellFolders({
    session,
    // The launch id; `heldShellFolders` reads the session's runtime id beside it.
    sessionId: launch.audit.sessionId,
    agentHome: launch.agentHome,
    registry: launch.registry,
    dorkHome: roots.dorkHome,
    ...(held ? { held } : {}),
  });
  return heldFolders ? { ...roots, heldFolders } : roots;
}

/**
 * {@link heldLaunchShellRoots}, held from the first call that is held until the process ends, as
 * the file-tool hooks are (`extension-write-note.ts`): a helper or timer a held turn started may
 * still run a command after a newer, unheld turn begins.
 *
 * @param session - The session's ceilings and its runtime id once known.
 * @param launch - What this launch knows.
 * @internal Exported for testing.
 */
export function heldLaunchRoots(
  session: Parameters<typeof heldLaunchShellRoots>[0],
  launch: ShellGuardLaunch
): () => Promise<ShellGuardRoots> {
  let latched: FolderHold | undefined;
  return async () => {
    const roots = await heldLaunchShellRoots(session, launch, latched);
    latched ??= roots.heldFolders?.heldBy;
    return roots;
  };
}

/**
 * The shell Claude Code runs commands in: its override when that names bash or zsh, else the
 * login shell. Anything else is unknown, so the forms that depend on the shell stay unclear (Z1).
 *
 * @param env - The environment the launch's shell starts with.
 * @internal Exported for testing.
 */
export function launchShell(
  env: Readonly<Record<string, string | undefined>>
): 'bash' | 'zsh' | 'unknown' {
  const name = (env.CLAUDE_CODE_SHELL || env.SHELL || '').split('/').pop();
  return name === 'zsh' || name === 'bash' ? name : 'unknown';
}

/**
 * The `PreToolUse` registration: on the tools that take a shell command, with folders read at call time, so a warm process
 * sees an agent registered after it started.
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param launch - What this launch knows.
 */
export function shellGuardMatcher(
  session: CeilingedMode<PermissionModeId> & { sdkSessionId?: string },
  launch: ShellGuardLaunch
): HookCallbackMatcher {
  return failClosed({
    matcher: 'Bash|Monitor|PowerShell',
    hooks: [
      createShellPathGuardHook(session, {
        roots: heldLaunchRoots(session, launch),
        check: (command, roots, reads) => guardHost().check(command, roots, reads),
        goingOnWithoutCheck,
        recordRefusal: createShellRefusalRecorder(launch.audit),
        sessionId: launch.audit.sessionId,
        log: logger,
      }),
    ],
  });
}
