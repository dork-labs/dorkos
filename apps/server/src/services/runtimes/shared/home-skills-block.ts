/**
 * The agent's own skills, listed in its context when it works outside its home
 * (DOR-3941).
 *
 * Every runtime finds skills from the working folder: Codex in
 * `<cwd>/.agents/skills`, Claude Code in the project and `~/.claude`. An agent
 * sent to work in a project folder lost the skills in its own home. This block
 * names them, with the path of each `SKILL.md`, so the agent can read one when
 * it applies. It is the same for every runtime because it rides the shared
 * context builder. Nothing is copied into the working folder: that would write
 * into the person's repository.
 *
 * Only the agent's registered home is read, never the working folder, whose
 * skills the runtime already loads (spec `agent-home-desk` I1, I11).
 *
 * @module services/runtimes/shared/home-skills-block
 */
import fs from 'node:fs';
import { PACKAGE_TEXT_MAX_BYTES, readTextFileWithinSync } from '@dorkos/shared/bounded-read';
import path from 'node:path';
import { scanSkillDirs, AGENTS_SKILLS_DIR } from '@dorkos/harness/scan';
import { resolveCommandIntent } from '@dorkos/shared/command-intents';
import {
  isUserInvocable,
  isModelInvocable,
  SkillFrontmatterSchema,
  SKILL_FILENAME,
} from '@dorkos/skills';
import { parseSkillFile } from '@dorkos/skills/parser';
import { homeOf, type AgentHome } from '@dorkos/shared/agent-facts';
import { scanSkillCommands } from '../codex/scan-skill-commands.js';
import { runtimeFacts } from '../agent-facts.js';

/** At most this many skills are listed, so a large home can't crowd the context. */
export const HOME_SKILLS_LIMIT = 40;
/** A description is cut to this many characters. */
const DESCRIPTION_LIMIT = 200;

/** The folder as the file system sees it, so two spellings of one folder match. */
function realFolder(folder: string): string {
  try {
    return fs.realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

/**
 * Whether `cwd` is the home or a folder inside it, where the runtime already
 * finds the home's skills.
 *
 * @param home - The agent's home.
 * @param cwd - The session's working folder.
 */
export function isInsideHome(home: string, cwd: string): boolean {
  const relative = path.relative(realFolder(home), realFolder(cwd));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The agent's registered home, by real path, when a session in `cwd` works
 * outside it, else `undefined` (DOR-5250). The home comes from the registry
 * through {@link resolveAgentHome}: a folder that is another agent's, or an
 * `agentPath` no agent is registered at, answers `undefined`. A runtime adds
 * the home's skills to the `/` menu, and Claude Code loads them, only from it.
 *
 * @param cwd - The session's working folder.
 * @param agentPath - The agent the session is for, as the server recorded it.
 */
export function homeOutside(cwd: string | undefined, agentPath?: string): string | undefined {
  if (!cwd) return undefined;
  const home = homeOf(runtimeFacts().home(cwd, agentPath));
  return home && !isInsideHome(home, cwd) ? realFolder(home) : undefined;
}

/** One line of agent-written text, with nothing that could close the block. */
function oneLine(text: string, limit: number): string {
  const flat = text.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/** Format one skill name, description and file for the outside-home prompt. */
export function formatHomeSkillLine(name: string, description: string, file: string): string {
  return `- ${oneLine(name, 80)}: ${oneLine(description, DESCRIPTION_LIMIT)} (${file})`;
}

/** Frame the outside-home skill list, or omit it when none are available. */
export function formatHomeSkillsBlock(lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return [
    '<agent_skills>',
    'You are working outside your home, so your own skills are not loaded here. When one applies, read its SKILL.md first and follow it.',
    ...lines,
    '</agent_skills>',
  ].join('\n');
}

/**
 * Build the `<agent_skills>` block, or `''` when the session works inside the
 * home or the home has no skills. It never throws: a skill that can't be read
 * is left out, so a turn always runs.
 *
 * @param home - The agent's registered home.
 * @param cwd - The session's working folder, when the caller knows it.
 * @param named - A Home command the owner explicitly named on this send.
 */
export function buildHomeSkillsBlock(
  home: AgentHome,
  cwd: string | undefined,
  named?: string
): string {
  // No working folder means nothing to compare with, so nothing is listed.
  if (!cwd || isInsideHome(home, cwd)) return '';
  const root = path.join(home, AGENTS_SKILLS_DIR);
  const lines: string[] = [];
  const skills = scanSkillDirs(root, AGENTS_SKILLS_DIR, { includeManagedProjections: true });
  // Match the same visible project commands as the Codex palette. A model-only
  // skill in this project doesn't take a person's slash command away from Home.
  const reference =
    named &&
    !resolveCommandIntent(named) &&
    !scanSkillCommands(cwd).some((entry) => entry.fullCommand === '/' + named)
      ? named
      : undefined;
  let overflow = 0;
  for (const skill of skills) {
    const file = path.join(root, skill.name, SKILL_FILENAME);
    try {
      const parsed = parseSkillFile(
        file,
        readTextFileWithinSync(file, PACKAGE_TEXT_MAX_BYTES, 'The SKILL.md'),
        SkillFrontmatterSchema,
        {
          requireNameMatch: false,
        }
      );
      if (!parsed.ok || /[\r\n<>]/u.test(file)) continue;
      const { meta } = parsed.definition;
      if (skill.name === reference && isUserInvocable(meta)) {
        lines.unshift(formatHomeSkillLine(skill.name, meta.description, file));
        if (lines.length > HOME_SKILLS_LIMIT) {
          lines.pop();
          overflow++;
        }
      } else if (isModelInvocable(meta)) {
        if (lines.length === HOME_SKILLS_LIMIT) overflow++;
        else lines.push(formatHomeSkillLine(skill.name, meta.description, file));
      }
    } catch {
      // An unreadable skill is left out; the rest still help.
    }
  }
  if (lines.length === 0) return '';
  if (overflow) lines.push(`(${overflow} more in ${root})`);
  return formatHomeSkillsBlock(lines);
}
