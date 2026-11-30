/** Pure command normalization shared by the OpenCode wrapper and installed catalog. */
import { readRawFrontmatter } from '@dorkos/skills/parser';
import { rewritePluginTokens } from './plugin-paths.js';

/** Split a markdown file into its leading YAML frontmatter lines and the body after it. */
function splitFrontmatter(content: string): { frontmatter: string[]; body: string } {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return { frontmatter: [], body: content };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      return { frontmatter: lines.slice(1, i), body: lines.slice(i + 1).join('\n') };
    }
  }
  return { frontmatter: [], body: content }; // unterminated frontmatter: treat the whole file as body
}

/** Read a single-line scalar frontmatter field (e.g. `description`) from split frontmatter lines. */
function frontmatterField(frontmatter: string[], field: string): string | undefined {
  const prefix = `${field}:`;
  for (const line of frontmatter) {
    if (line.startsWith(prefix)) return line.slice(prefix.length).trim();
  }
  return undefined;
}

/** The native name is the same flat key the generated command filename uses. */
export function opencodePackageCommandName(packageName: string, command: string): string {
  return `${packageName}-${command}`;
}

/**
 * Retain the wrapper's exact YAML bytes and expose the same scalar as plain config text.
 *
 * @param content - The command file, its package tokens unresolved.
 * @param packageRoot - The folder the package's tokens resolve to.
 */
export function opencodePackageCommandContent(content: string, packageRoot: string) {
  return opencodePackageCommandParts(rewritePluginTokens(content, packageRoot));
}

/**
 * A command file's description and template, from text whose package tokens are
 * already resolved (an installed command's verified text, DOR-4440).
 *
 * @param text - The command file, its tokens resolved.
 */
export function opencodePackageCommandParts(text: string) {
  const { frontmatter, body } = splitFrontmatter(text);
  const raw = frontmatterField(frontmatter, 'description');
  const descriptionHeader = raw !== undefined ? `---\ndescription: ${raw}\n---\n` : '';
  const description = readRawFrontmatter(descriptionHeader)?.data.description;
  return {
    descriptionHeader,
    description: typeof description === 'string' ? description : undefined,
    template: body,
  };
}
