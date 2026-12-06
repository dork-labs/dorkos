/**
 * @dorkos/marketplace — What a skill's `allowed-tools` lets it run.
 *
 * A skill or command's frontmatter `allowed-tools` lets the agent use those
 * tools without asking while the skill is in use. A `Bash` entry is a shell
 * command allow. Scoped (`Bash(git status:*)`) it runs the commands it names;
 * unscoped (`Bash`, `Bash(*)`) it runs any command at all, which is the one
 * the package validator warns about and the install preview flags (DOR-3059).
 *
 * Pure and browser-safe: the validator, the app and the CLI all read the same
 * answer from here.
 *
 * @module @dorkos/marketplace/command-allows
 */

/**
 * A frontmatter `allowed-tools` value as its entries: a string list, or one
 * string separated by commas or spaces (a space inside `Bash(...)` stays with
 * its entry). Anything else reads as none.
 *
 * @param value - The frontmatter value, as parsed.
 */
export function parseAllowedTools(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((t): t is string => typeof t === 'string');
  if (typeof value === 'string') {
    return value
      .split(/,\s*|\s+(?![^(]*\))/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

/** The Claude Code tool that runs shell commands. Tool names are case-sensitive. */
const COMMAND_TOOL = 'Bash';

/** `Bash(<specifier>)`, capturing the specifier. */
const SCOPED_ALLOW = /^Bash\((.*)\)$/s;

/**
 * Whether one `allowed-tools` entry lets the agent run ANY shell command
 * without asking: a bare `Bash`, a `Bash(...)` whose specifier is empty or
 * starts with a wildcard (`Bash(*)`, `Bash(:*)`, `Bash(* --help)`), or a bare
 * `*` tool.
 *
 * @param tool - One entry, as written.
 */
export function isBroadCommandAllow(tool: string): boolean {
  const entry = tool.trim();
  if (entry === COMMAND_TOOL || entry === '*') return true;
  const scoped = SCOPED_ALLOW.exec(entry);
  if (scoped === null) return false;
  const specifier = (scoped[1] ?? '').trim();
  return specifier === '' || specifier.startsWith('*') || /^[:*\s]+$/.test(specifier);
}

/**
 * Whether one `allowed-tools` entry lets the agent run shell commands at all,
 * scoped or not.
 *
 * @param tool - One entry, as written.
 */
function isCommandAllow(tool: string): boolean {
  return isBroadCommandAllow(tool) || SCOPED_ALLOW.test(tool.trim());
}

/**
 * Whether a skill's `allowed-tools` lets it run shell commands without asking.
 *
 * @param tools - The skill's entries.
 */
export function allowsCommands(tools: readonly string[]): boolean {
  return tools.some(isCommandAllow);
}

/**
 * The entries that let a skill run any shell command without asking, in the
 * order written.
 *
 * @param tools - The skill's entries.
 */
export function broadCommandAllows(tools: readonly string[]): string[] {
  return tools.filter(isBroadCommandAllow);
}
