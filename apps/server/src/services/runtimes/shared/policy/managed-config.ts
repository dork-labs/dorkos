/** Share Claude Code's content pin with every managed-server launch. */
import { readHomeManifest } from '@dorkos/shared/agent-facts';
import { runtimeFacts } from '../../agent-facts.js';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import { resolveFolderConfigForLaunch } from '../../claude-code/folder-settings/launch-folder-config.js';

/** The turn a managed-server launch belongs to. */
export interface ManagedConfigTurn {
  /** The turn runs at Full autonomy. */
  full: boolean;
  /** The chat it runs in, which its Full line in Activity is written for. */
  sessionId?: string;
}

/**
 * Hold changed manifests below Full without recording a Full load as approved.
 *
 * With no chat it fails closed: a Full launch nobody could write an Activity line for is checked
 * as one below Full, so a changed manifest is held.
 *
 * @param home - The turn's agent home, if any; none has no manifest to hold.
 * @param cwd - The folder the turn launches in.
 * @param turn - Whether it runs at Full, and its chat.
 * @param mesh - The agent registry, when the runtime has one.
 */
export async function managedConfigHeld(
  home: string | undefined,
  cwd: string,
  turn: ManagedConfigTurn,
  mesh?: AgentRegistryPort
): Promise<boolean> {
  if (!home) return false;
  let agent = mesh?.getByPath(home);
  if (!agent) {
    const resolved = runtimeFacts().home(home, home);
    if (resolved.kind !== 'home') return true;
    const manifest = await readHomeManifest(resolved.home);
    if (!manifest?.id) return true;
    agent = { id: manifest.id, name: manifest.name };
  }
  const decision = await resolveFolderConfigForLaunch({
    home,
    cwd,
    full: turn.full && turn.sessionId !== undefined,
    ...(turn.sessionId !== undefined ? { sessionId: turn.sessionId } : {}),
    agent: agent ? { id: agent.id, name: agent.displayName ?? agent.name ?? agent.id } : undefined,
  });
  return decision.held.includes('manifest');
}
