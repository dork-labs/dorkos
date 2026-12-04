import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { AGENTS_SKILLS_DIR, scanSkillDirs } from '@dorkos/harness/scan';
import { homeOf, type AgentHome } from '@dorkos/shared/agent-facts';
import { resolveCommandIntent } from '@dorkos/shared/command-intents';
import type { CommandRegistry } from '@dorkos/shared/types';
import { isUserInvocable, SKILL_FILENAME, SkillFrontmatterSchema } from '@dorkos/skills';
import { parseSkillFile } from '@dorkos/skills/parser';
import { runtimeFacts } from '../../agent-facts.js';
import {
  formatHomeSkillLine,
  formatHomeSkillsBlock,
  HOME_SKILLS_LIMIT,
  isInsideHome,
} from '../../shared/home-skills-block.js';
import { diskContextSource } from '../../shared/source/agent-context-source.js';
import { installedCommandRegistry } from './installed-command-dispatch.js';
import { openCodeProjectChain } from './project-instructions.js';

interface Skill {
  name: string;
  description: string;
  file: string;
  target: string;
  userInvocable: boolean;
}

// These compatibility roots still load in OpenCode with project config disabled.
const PROJECT_SKILL_ROOTS = [AGENTS_SKILLS_DIR, '.claude/skills'] as const;

/** OpenCode keys a skill by frontmatter, including a managed pkg__skill link. */
function readSkills(
  folders: readonly string[],
  roots: readonly string[]
): Map<string, Skill | null> {
  const skills = new Map<string, Skill | null>();
  for (const folder of folders) {
    for (const relativeRoot of roots) {
      const root = path.join(folder, relativeRoot);
      for (const entry of scanSkillDirs(root, relativeRoot, { includeManagedProjections: true })) {
        const file = path.join(root, entry.name, SKILL_FILENAME);
        try {
          const parsed = parseSkillFile(file, readFileSync(file, 'utf-8'), SkillFrontmatterSchema, {
            requireNameMatch: false,
          });
          if (!parsed.ok) continue;
          const { meta } = parsed.definition;
          const target = realpathSync(file);
          const first = skills.get(meta.name);
          if (first !== undefined) {
            // One skill linked from both compatibility roots keeps one row. A
            // genuinely different definition has no portable winner.
            if (first?.target !== target) skills.set(meta.name, null);
            continue;
          }
          skills.set(meta.name, {
            name: meta.name,
            description: meta.description,
            file,
            target,
            userInvocable: isUserInvocable(meta),
          });
        } catch {
          // Vanished or unreadable skills leave no menu entry.
        }
      }
    }
  }
  return skills;
}

function projectSkills(cwd: string): Map<string, Skill | null> {
  return readSkills(openCodeProjectChain(cwd), PROJECT_SKILL_ROOTS);
}

/** Keep the same names and budget on both the menu and the outside-home turn. */
function outsideSkills(home: AgentHome, project: ReadonlyMap<string, unknown>): Skill[] {
  return [...readSkills([home], [AGENTS_SKILLS_DIR]).values()]
    .filter(
      (skill): skill is Skill =>
        skill !== null && !project.has(skill.name) && !/[\r\n<>]/u.test(skill.file)
    )
    .slice(0, HOME_SKILLS_LIMIT);
}

/** Name the home files OpenCode can read using its ordinary tool permission flow. */
export function openCodeHomeSkillsBlock(home: AgentHome, cwd: string): string {
  if (isInsideHome(home, cwd)) return '';
  return formatHomeSkillsBlock(
    outsideSkills(home, projectSkills(cwd)).map((skill) =>
      formatHomeSkillLine(skill.name, skill.description, skill.file)
    )
  );
}

/** Merge verified installed commands with the local project and reachable home skills. */
export async function openCodeSkillMenu(
  cwd?: string,
  agentPath?: string
): Promise<CommandRegistry> {
  const installed = await installedCommandRegistry(cwd);
  if (!cwd) return installed;
  const project = projectSkills(cwd);
  const home = homeOf(runtimeFacts().home(cwd, agentPath));
  const homeSkills =
    home && !isInsideHome(home, cwd) && (await diskContextSource.manifest(home).catch(() => null))
      ? outsideSkills(home, project)
      : [];
  const taken = new Set(installed.commands.map((entry) => entry.command));
  const skills = [...project.values(), ...homeSkills]
    .filter(
      (skill): skill is Skill =>
        skill !== null &&
        skill.userInvocable &&
        !taken.has(skill.name) &&
        !resolveCommandIntent(skill.name)
    )
    .sort((first, second) => first.name.localeCompare(second.name))
    .map((skill) => ({
      command: skill.name,
      fullCommand: '/' + skill.name,
      description: skill.description,
    }));
  return { ...installed, commands: [...installed.commands, ...skills] };
}
