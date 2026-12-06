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
 * string separated by commas or spaces. A comma or space inside `Bash(...)`
 * stays with its entry, so `Bash(git commit -m "a, b")` is one entry.
 * Anything else reads as none.
 *
 * @param value - The frontmatter value, as parsed.
 */
export function parseAllowedTools(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((t): t is string => typeof t === 'string');
  if (typeof value === 'string') {
    return value
      .split(/(?:,\s*|\s+)(?![^(]*\))/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * The Claude Code tools that run shell commands: `Bash`, and `PowerShell` on
 * Windows. Tool names are case-sensitive.
 */
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

/** `Bash(<specifier>)` or `PowerShell(<specifier>)`, capturing the specifier. */
const SCOPED_ALLOW = /^(?:Bash|PowerShell)\((.*)\)$/s;

/**
 * Programs that run code they are handed: shells, language interpreters and
 * package runners. `Bash(sh:*)`, `Bash(node -e *)` and `Bash(npx *)` run
 * anything, so they count as broad (the PM's call on DOR-3059). A fixed script
 * or package after them (`Bash(node scripts/build.js:*)`, `Bash(npx prettier:*)`)
 * runs only that, so it does not.
 */
const RUNS_CODE = new Set(
  [
    'sh bash zsh fish dash ksh csh tcsh pwsh powershell cmd',
    'node deno bun python python2 python3 ruby perl php lua osascript',
    'npx pnpx bunx uvx pipx',
  ]
    .join(' ')
    .split(' ')
);

/** A versioned interpreter name, such as `python3.12` or `node22`. */
const VERSIONED_INTERPRETER = /^(?:python|node|ruby|perl|php|lua)[\d.]+$/;

/**
 * Programs that run the command written after them. They are read past, with
 * their options, `NAME=value` settings and numbers (`timeout 10`), to the
 * command they run: `Bash(sudo:*)` runs anything, `Bash(env CI=1 make:*)`
 * runs only `make`.
 */
const RUNS_NEXT = new Set(
  'env xargs sudo doas su eval exec command nohup nice timeout time watch'.split(' ')
);

/** A word that is a wildcard, quoted or not. */
const isWildcard = (word: string) => /^["']?\*/.test(word);

/** A word a wrapper takes before its command: an option, a setting or a number. */
const isWrapperArgument = (word: string) =>
  word.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /^\d[\d.]*[smhd]?$/.test(word);

/**
 * Whether a `Bash(...)` specifier with a wildcard lets anything run: the
 * wildcard comes before any fixed program, read past wrappers, or straight
 * after a program that runs code (past its options).
 *
 * @param specifier - The text inside `Bash(...)`, trimmed. The legacy prefix
 *   form `cmd:*` reads as `cmd *`.
 */
function wildcardRunsAnything(specifier: string): boolean {
  const words = specifier.replace(/:\*$/, ' *').split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length) {
    const word = words[i]!;
    if (isWildcard(word)) return true;
    const program = word.slice(word.lastIndexOf('/') + 1);
    i += 1;
    if (RUNS_NEXT.has(program)) {
      while (i < words.length && isWrapperArgument(words[i]!)) i += 1;
      continue;
    }
    if (RUNS_CODE.has(program) || VERSIONED_INTERPRETER.test(program)) {
      while (i < words.length && words[i]!.startsWith('-')) i += 1;
      return i < words.length && isWildcard(words[i]!);
    }
    return false;
  }
  return false;
}

/**
 * Whether one `allowed-tools` entry lets the agent run ANY shell command
 * without asking: a bare `Bash`, a `Bash(...)` whose specifier is empty or
 * only wildcards (`Bash(*)`, `Bash(:*)`), one whose wildcard comes before any
 * fixed program (`Bash(* --help)`, `Bash(sudo:*)`) or straight after a program
 * that runs code (`Bash(sh:*)`, `Bash(python3 -c *)`), or a bare `*` tool.
 *
 * @param tool - One entry, as written.
 */
export function isBroadCommandAllow(tool: string): boolean {
  const entry = tool.trim();
  if (COMMAND_TOOLS.has(entry) || entry === '*') return true;
  const scoped = SCOPED_ALLOW.exec(entry);
  if (scoped === null) return false;
  const specifier = (scoped[1] ?? '').trim();
  if (specifier === '' || /^[:*\s]+$/.test(specifier)) return true;
  return specifier.includes('*') && wildcardRunsAnything(specifier);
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

/** The longest reason shown; a longer one is cut here. */
export const ALLOW_REASON_MAX_CHARS = 200;

/** A skill's own words on why it needs its allowed tools. */
export interface AllowReason {
  /** The reason on one line, cut to {@link ALLOW_REASON_MAX_CHARS} with an ellipsis. */
  text: string;
  /** Whether it was longer and so was cut. */
  cut: boolean;
}

/**
 * The reason a skill or command gives for its `allowed-tools`, from its
 * frontmatter `metadata.allowed-tools-reason` (DOR-3059). It sits under
 * `metadata`, where the Agent Skills format keeps a client's own fields, so
 * other tools that read the skill are not thrown by it.
 *
 * It is the package's own words, so it is put on one line and cut short here;
 * whoever shows it still reveals hidden characters, as for any package text.
 *
 * @param frontmatter - The file's parsed frontmatter.
 * @returns The reason, or `undefined` when it gives none.
 */
export function readAllowReason(frontmatter: Record<string, unknown>): AllowReason | undefined {
  const metadata = frontmatter.metadata;
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))
    return undefined;
  const raw = (metadata as Record<string, unknown>)['allowed-tools-reason'];
  if (typeof raw !== 'string') return undefined;
  const line = raw.replace(/\s+/g, ' ').trim();
  if (line === '') return undefined;
  const chars = Array.from(line);
  if (chars.length <= ALLOW_REASON_MAX_CHARS) return { text: line, cut: false };
  return {
    text: `${chars
      .slice(0, ALLOW_REASON_MAX_CHARS - 1)
      .join('')
      .trimEnd()}…`,
    cut: true,
  };
}
