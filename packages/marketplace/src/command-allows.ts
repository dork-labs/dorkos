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
 * stays with its entry, so `Bash(git commit -m "a, b")` is one entry; a stray
 * `)` closes nothing. One pass, so a long hostile value costs linear time.
 * Anything else reads as none.
 *
 * @param value - The frontmatter value, as parsed.
 */
export function parseAllowedTools(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((t): t is string => typeof t === 'string');
  if (typeof value !== 'string') return [];
  const entries: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= value.length; i += 1) {
    const char = value[i];
    if (char === '(') depth += 1;
    else if (char === ')' && depth > 0) depth -= 1;
    else if (char === undefined || (depth === 0 && (char === ',' || /\s/.test(char)))) {
      const entry = value.slice(start, i).trim();
      if (entry !== '') entries.push(entry);
      start = i + 1;
    }
  }
  // An unclosed `(` would swallow the rest of the line; read it the plain way
  // too, so nothing hides inside it.
  if (depth > 0) {
    const seen = new Set(entries);
    for (const entry of value.split(/[,\s]+/)) {
      if (entry !== '' && !seen.has(entry)) {
        seen.add(entry);
        entries.push(entry);
      }
    }
  }
  return entries;
}

/**
 * The Claude Code tools that run shell commands: `Bash`, and `PowerShell` on
 * Windows. Tool names are case-sensitive.
 */
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

/** `Bash(<specifier>)` or `PowerShell(<specifier>)`, capturing the specifier. */
const SCOPED_ALLOW = /^(?:Bash|PowerShell)\(([\s\S]*)\)$/;

const words = (list: string) => new Set(list.split(' '));

/**
 * Programs that run code they are handed: shells, language interpreters and
 * package runners. `Bash(sh:*)`, `Bash(node -e *)` and `Bash(npx *)` run
 * anything, so they count as broad (the PM's call on DOR-3059). A fixed script
 * or package straight after them (`Bash(node scripts/build.js:*)`,
 * `Bash(npx prettier:*)`) runs only that, so it does not.
 */
const RUNS_CODE = words(
  'sh bash zsh fish dash ksh csh tcsh pwsh powershell cmd ' +
    'node deno bun python python2 python3 ruby perl php lua osascript tsx ts-node awk gawk ' +
    'npx pnpx bunx uvx pipx'
);

/** A versioned interpreter name, such as `python3.12` or `node22`. */
const VERSIONED_INTERPRETER = /^(?:python|node|ruby|perl|php|lua)[\d.]+$/;

/** Tools whose subcommand runs a package or script: `npm exec`, `pnpm dlx`, `uv run`. */
const RUNNER_SUBCOMMANDS: Record<string, Set<string>> = {
  npm: words('exec x'),
  pnpm: words('dlx exec'),
  yarn: words('dlx exec'),
  uv: words('run'),
  bundle: words('exec'),
  deno: words('run eval'),
  bun: words('x run'),
  pipx: words('run'),
};

/**
 * Programs that run the command written after them. Any wildcard after one
 * counts as broad: their options take values (`sudo -u root *`), so where the
 * command starts cannot be read reliably, and this is only a warning.
 */
const RUNS_NEXT = words(
  'env xargs sudo doas su eval exec command nohup nice timeout time watch source builtin ' +
    'busybox stdbuf caffeinate flock setsid script ' +
    // PowerShell's own ways to run a string or a program.
    'iex invoke-expression start-process saps start invoke-command icm & .'
);

/** A `NAME=value` setting written before the command. */
const isSetting = (word: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);

/** Whether a character is a straight quote. */
const isQuote = (char: string | undefined) => char === '"' || char === "'";

/**
 * A word with its surrounding quotes removed; an all-quotes word becomes ''.
 * A loop rather than a regex, so a long run of quotes inside a word costs one
 * pass, not one per quote.
 */
function unquoted(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && isQuote(word[start])) start += 1;
  while (end > start && isQuote(word[end - 1])) end -= 1;
  return word.slice(start, end);
}

/**
 * Whether what follows a program that runs code lets anything run: a wildcard
 * in its first argument, or an option first (`-c *`, `-r ./x *`; options take
 * values, so any later wildcard counts). `python -m <module>` with a fixed
 * module, like a fixed script, runs only that.
 */
function codeArgumentsRunAnything(rest: readonly string[]): boolean {
  const first = rest[0];
  if (first === undefined) return false;
  if (first.includes('*')) return true;
  if (first === '-m') return rest[1] === undefined || rest[1].includes('*');
  if (first.startsWith('-') || /^\/c$/i.test(first)) return rest.some((w) => w.includes('*'));
  return false;
}

/**
 * Whether a `Bash(...)` specifier with a wildcard lets anything run. Leading
 * `NAME=value` settings are read past. Then it is broad when the program word
 * itself holds a wildcard (`Bash(b*)`, `Bash(/bin/*)`), when the program runs
 * the command after it and a wildcard follows (`Bash(sudo:*)`), or when the
 * program runs code and its arguments let anything run (`Bash(sh -c *)`).
 *
 * @param specifier - The text inside `Bash(...)`, trimmed. The legacy prefix
 *   form `cmd:*` reads as `cmd *`.
 */
function wildcardRunsAnything(specifier: string): boolean {
  const all = specifier.replace(/:\*$/, ' *').split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < all.length && isSetting(all[i]!)) {
    // `PAGER=* git log` lets the setting name any program.
    if (all[i]!.includes('*')) return true;
    i += 1;
  }
  const word = all[i];
  if (word === undefined) return true;
  if (word.includes('*')) return true;
  const written = unquoted(word);
  const raw = written.replace(/^\\(?!\\)/, '');
  // A shell or interpreter is one wherever it lives (`bin/sh`, `/usr/bin/env`),
  // so its name is read past any directory. A wrapper's name is matched only
  // bare or on a path that leaves the package (absolute, `~`, `$HOME`, `..`):
  // `./script` or `scripts/start` is the package's own program, not `script`
  // or `start`.
  const program = raw
    .slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1)
    .toLowerCase()
    .replace(/\.exe$/, '');
  const bareOrAbsolute =
    !/[/\\]/.test(raw) ||
    /^(?:\/|~|\$|[A-Za-z]:[/\\]|\\\\)/.test(written) ||
    /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(raw);
  const rest = all.slice(i + 1);
  if (bareOrAbsolute && RUNS_NEXT.has(program)) {
    // `command -v` only looks a program up.
    if (program === 'command' && /^-[vV]$/.test(rest[0] ?? '')) return false;
    return rest.some((w) => w.includes('*'));
  }
  const subcommands = RUNNER_SUBCOMMANDS[program];
  if (subcommands !== undefined) {
    // Past options (`npm -y exec`); a wildcard subcommand (`npm:*`) can be `exec`.
    let j = 0;
    while (j < rest.length && rest[j]!.startsWith('-')) j += 1;
    const sub = rest[j];
    if (sub === undefined) return rest.some((w) => w.includes('*'));
    if (sub.includes('*')) return true;
    if (subcommands.has(sub)) return codeArgumentsRunAnything(rest.slice(j + 1));
  }
  // After the runner check: `bun run <script>` is a runner, `bun <file>` code.
  return (
    (RUNS_CODE.has(program) || VERSIONED_INTERPRETER.test(program)) &&
    codeArgumentsRunAnything(rest)
  );
}

/**
 * Whether one `allowed-tools` entry lets the agent run ANY shell command
 * without asking: a bare `Bash`, a `Bash(...)` whose specifier is empty or
 * only wildcards (`Bash(*)`, `Bash(:*)`), one whose program word holds a
 * wildcard (`Bash(b*)`), one where a wildcard follows a wrapper
 * (`Bash(sudo:*)`) or lets a program that runs code run anything
 * (`Bash(sh:*)`, `Bash(python3 -c *)`, `Bash(npm exec *)`), or a bare `*` tool.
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
 * The reason a skill or command gives for its `allowed-tools`. Its output is
 * bound into approvals and global-plugin digests (DOR-3059), so any change to
 * how it cleans a reason up asks again for every package that gives one; the
 * exact output is pinned by a test.
 *
 * Read, from its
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
  // Lookalike quotes become straight ones, which JSON-quoting escapes, so a
  // reason cannot seem to close its own quote and add a sentence.
  const line = raw
    .replace(/[\u00AB\u00BB\u201C-\u201F\u2033\u2036\u275D\u275E\uFF02]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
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
