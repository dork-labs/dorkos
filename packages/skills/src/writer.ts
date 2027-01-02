import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { SKILL_FILENAME } from './constants.js';
import { stringifyFrontmatter } from './frontmatter.js';

/**
 * Write a SKILL.md file atomically inside a named directory.
 *
 * Creates the directory structure `{parentDir}/{name}/SKILL.md`.
 * Goes through the shared atomic writer, so a crash leaves the old file whole.
 *
 * @param parentDir - The directory containing skill subdirectories
 * @param name - Kebab-case skill name (becomes the directory name)
 * @param frontmatter - YAML frontmatter fields
 * @param body - Markdown body content (agent instructions / prompt)
 * @returns Absolute path to the written SKILL.md file
 */
export async function writeSkillFile(
  parentDir: string,
  name: string,
  frontmatter: Record<string, unknown>,
  body: string
): Promise<string> {
  const targetPath = path.join(parentDir, name, SKILL_FILENAME);
  await writeFileAtomic(targetPath, stringifyFrontmatter(body, frontmatter));
  return targetPath;
}

/**
 * Delete a skill directory and all its contents.
 *
 * @param parentDir - The directory containing skill subdirectories
 * @param name - Kebab-case skill name (the directory to remove)
 */
export async function deleteSkillDir(parentDir: string, name: string): Promise<void> {
  const skillDir = path.join(parentDir, name);
  await fs.rm(skillDir, { recursive: true, force: true });
}
