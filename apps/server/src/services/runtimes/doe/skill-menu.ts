import { homeOf } from '@dorkos/shared/agent-facts';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import type { CommandEntry } from '@dorkos/shared/types';
import { runtimeFacts } from '../agent-facts.js';
import { turnProtectedRoots } from '../shared/policy/turn-protected-roots.js';
import { assembleDoeResources } from './resources.js';

/** List the same working-folder, agent-home and installed skills Doe can load on a turn. */
export async function doeSkillCommands(
  cwd?: string,
  agentPath?: string,
  mesh?: AgentRegistryPort
): Promise<CommandEntry[]> {
  if (!cwd) return [];
  const resolution = runtimeFacts().home(cwd, agentPath);
  if (resolution.kind === 'refused') return [];
  const agentHome = homeOf(resolution);
  try {
    const { resources } = await assembleDoeResources({
      cwd,
      agentPath: agentHome,
      protectedRoots: turnProtectedRoots(cwd, agentHome, mesh),
    });
    // A menu pick sends ordinary text. It cannot activate a host-only skill.
    return (await resources.skills())
      .filter((skill) => !skill.disableModelInvocation && skill.userInvocable !== false)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((skill) => ({
        command: skill.name,
        fullCommand: '/' + skill.name,
        description: skill.description,
      }));
  } catch {
    // Leave the menu empty if Doe itself cannot load this catalog.
    return [];
  }
}
