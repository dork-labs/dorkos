#!/usr/bin/env node
/**
 * PR Create Guard Hook
 *
 * PreToolUse(Bash) guard that refuses opening a pull request any way but
 * `scripts/open-pr.sh`, and says what to run instead.
 *
 * WHY THIS IS CODE AND NOT PROSE
 *
 * PRs were opened with a raw `gh pr create`, following the
 * creating-pull-requests skill plus coordinator briefs, and the two drifted:
 * on 2026-11-20 a brief told agents to open security-path PRs with `hold`,
 * while the arm script refuses `hold` and never lifts it, and 19 PRs sat for
 * 9 hours. scripts/open-pr.sh now holds every rule for opening a PR (the cap,
 * the computed labels, the provenance line, a hold only with a reason), pinned
 * by scripts/test-open-pr.sh. This guard is what makes it the only road.
 *
 * WHAT IT BLOCKS
 *   - `gh pr create` and its alias `gh pr new`, with `-R`/`--repo` anywhere gh
 *     accepts it.
 *   - `gh api` that POSTs to `.../pulls` (the REST create endpoint): an
 *     explicit `-X POST`/`--method POST`, or no method at all with a field or
 *     `--input`, which gh sends as a POST.
 *   - `gh api graphql` whose query names the `createPullRequest` mutation.
 *   - Each of those behind a runner (`timeout`, `env`, `xargs`, ...), inside
 *     `sh -c`/`eval`, in a substitution, or in text piped into a shell, read
 *     the same way merge-guard.mjs reads them.
 *
 * WHAT IT DELIBERATELY ALLOWS (keep it narrow)
 *   - `scripts/open-pr.sh` itself: it runs `gh pr create` inside a script,
 *     which this hook never sees.
 *   - Every other `gh pr` subcommand: view, edit, list, checks, comment,
 *     ready, merge, diff, close.
 *   - `gh api .../pulls` as a GET (no method and no fields, or `-X GET`), and
 *     POSTs to anything under a PR (`.../pulls/12/comments`, reviews).
 *   - `gh stack submit`, which opens stacked layers through its own code.
 *   - Text that names `gh pr create`: a commit message, a PR body, an echo, a
 *     grep, a heredoc written to a file.
 *
 * COVERAGE THIS DOES NOT HAVE
 *
 * It reads command text only, like merge-guard.mjs: a `gh pr create` inside a
 * script on disk, an alias, `curl` with a token, or a harness that does not
 * run Claude hooks walks past it. For Codex and OpenCode agents the backstop
 * is .github/workflows/queue-hold-reason.yml, which flags a `hold` with no reason.
 *
 * ACCEPTED TEXT-ONLY LIMITS (Security's PASS on #4440; defense in depth). The
 * real boundary is ruleset 19893973 (required checks, no bypass) and the merge
 * queue: a PR opened by another road still cannot merge without them. This hook
 * keeps agents on scripts/open-pr.sh. Two holes are known and accepted:
 *   - a script prepared in an EARLIER Bash call that reads stdin
 *     (`bash p.sh <<'EOF'` with a `gh pr create` in the body): this hook sees
 *     one command line, never the file written by a previous call;
 *   - a same-line write run under a different spelling than this hook can
 *     resolve. Paths the line writes (`>`, `tee`) and later runs (`bash <file>`,
 *     `sh`, `source`) ARE compared after resolving each against the tracked
 *     folder (the payload cwd plus every `cd` before that point), so
 *     `cat > /tmp/p.sh …; cd /tmp && bash p.sh` is caught. A `cd` it cannot
 *     resolve (a variable, `-`, a subshell) falls back to comparing file names;
 *     anything past that (a symlink, a path built in a variable) walks past.
 *
 * It fails CLOSED when node cannot start (run-node-hook.sh) and OPEN when it
 * crashes on a payload, like its siblings.
 *
 * Fixtures: scripts/test-pr-create-guard.sh.
 */

import path from 'path';
import {
  splitSegments,
  maskUnexpandedText,
  extractSubstitutions,
  tokenize,
  stripCommandPrefixes,
  readWrappedCommand,
  segmentCwds,
  writtenFiles,
  wasWritten,
} from './lib/shell-command.mjs';

const { basename } = path;

const PR_CREATE_MESSAGE = `Blocked: open pull requests with scripts/open-pr.sh, not gh pr create.

The script is the one place the rules for opening a PR live: the open-PR cap,
review:light or review:deep from the security paths, skip-changelog and
needs-design from the diff, the provenance line, and a hold only with a reason
(a hold with no reason left 19 PRs stuck for 9 hours on 2026-11-20).

Run this instead (push the branch first):

  scripts/open-pr.sh --title "<type>(<scope>): <summary>" --body-file <file> \\
    [--draft] [--hold "<reason>"] [--extra-label <label>] [--dry-run]

--dry-run prints the labels and the exact gh command without running it.
The guide: .agents/skills/creating-pull-requests/SKILL.md.`;

/** `gh api` options that consume the next token as their value. */
const API_OPTIONS_WITH_VALUE = new Set([
  '-X',
  '--method',
  '-H',
  '--header',
  '-f',
  '--raw-field',
  '-F',
  '--field',
  '--input',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--hostname',
  '-p',
  '--preview',
  '--cache',
]);

/** `gh api` options that send a body, which makes gh default to POST. */
const API_BODY_OPTIONS = new Set(['-f', '--raw-field', '-F', '--field', '--input']);

/** `gh api` options whose value can carry a GraphQL query. */
const API_FIELD_OPTIONS = new Set(['-f', '--raw-field', '-F', '--field']);

/** The REST create endpoint: `[/]repos/<o>/<r>/pulls`, optional query string. */
const REST_CREATE_ENDPOINT = /(?:^|\/)pulls\/?(?:\?.*)?$/;

/** The GraphQL mutation that opens a pull request. */
const GRAPHQL_CREATE_MUTATION = /\bcreatePullRequest\b/;

/** gh flags that consume the next token when written without `=`. */
const GH_FLAGS_WITH_VALUE = new Set(['-R', '--repo', '--hostname']);

/** Words that run the rest of their arguments as a command (as merge-guard). */
const RUNNERS = new Set([
  'timeout',
  'gtimeout',
  'exec',
  'xargs',
  'env',
  'nice',
  'nohup',
  'sudo',
  'doas',
  'command',
  'time',
  'stdbuf',
  'ionice',
  'caffeinate',
  'watch',
  'ssh',
  'parallel',
]);

/** Commands that execute text fed to them on stdin or as their argument. */
const STDIN_SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'ssh',
  'eval',
  'source',
  '.',
]);

/** Shell options that take the next word as their value (not a script file). */
const SHELL_FLAGS_WITH_VALUE = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

/** A redirection written apart from its target: `<`, `<<`, `<<-`, `>`, `2>>`, `>|`, `&>`. */
const BARE_REDIRECTION = /^(\d*[<>]+[-|&]?|&>>?)$/;

/** A "script file" that is really stdin: `bash /dev/stdin <<EOF` runs the body. */
const STDIN_DEVICE = /^\/dev\/(stdin|fd\/\d+)$|^\/proc\/self\/fd\/\d+$/;

/**
 * Skip flags (and the value a `-R` style flag takes) to reach the next word.
 *
 * @param {string[]} tokens - Tokens to walk.
 * @returns {string[]} Tokens from the first word that is not a flag or its value.
 */
function skipFlags(tokens) {
  let index = 0;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    index += GH_FLAGS_WITH_VALUE.has(tokens[index]) ? 2 : 1;
  }
  return tokens.slice(index);
}

/**
 * Decide whether a `gh api ...` invocation opens a pull request.
 *
 * @param {string[]} args - Arguments after `api`.
 * @returns {string | null} A refusal message, or null to allow.
 */
function checkApi(args) {
  let method = null;
  let sendsBody = false;
  const positionals = [];
  const fieldValues = [];

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '-X' || arg === '--method') {
      method = args[index + 1] ?? null;
      index++;
      continue;
    }
    if (arg.startsWith('--method=')) {
      method = arg.slice('--method='.length);
      continue;
    }
    if (/^-X./.test(arg)) {
      method = arg.slice(2);
      continue;
    }
    if (API_BODY_OPTIONS.has(arg)) {
      sendsBody = true;
      if (API_FIELD_OPTIONS.has(arg)) fieldValues.push(args[index + 1] ?? '');
      index++;
      continue;
    }
    const equals = arg.indexOf('=');
    if (arg.startsWith('--') && equals !== -1) {
      const name = arg.slice(0, equals);
      if (API_BODY_OPTIONS.has(name)) sendsBody = true;
      if (API_FIELD_OPTIONS.has(name)) fieldValues.push(arg.slice(equals + 1));
      continue;
    }
    // Attached short values: `-ftitle=x`, `-Fbody=@f`.
    if (/^-[fF]./.test(arg)) {
      sendsBody = true;
      fieldValues.push(arg.slice(2));
      continue;
    }
    if (API_OPTIONS_WITH_VALUE.has(arg)) {
      index++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    positionals.push(arg);
  }

  const [endpoint] = positionals;
  if (!endpoint) return null;

  if (endpoint === 'graphql') {
    return fieldValues.some((value) => GRAPHQL_CREATE_MUTATION.test(value))
      ? PR_CREATE_MESSAGE
      : null;
  }

  if (!REST_CREATE_ENDPOINT.test(endpoint)) return null;
  const effective = method ? method.toUpperCase() : sendsBody ? 'POST' : 'GET';
  return effective === 'POST' ? PR_CREATE_MESSAGE : null;
}

/**
 * Decide whether an already-tokenized command opens a pull request.
 *
 * @param {string[]} tokens - Tokens of one command, prefixes stripped.
 * @param {number} depth - Current unwrapping depth.
 * @returns {string | null} A refusal message, or null to allow.
 */
function inspectTokens(tokens, depth, cwd = process.cwd()) {
  if (tokens.length === 0) return null;
  const name = basename(tokens[0]);

  if (RUNNERS.has(name) || /^-|=/.test(tokens[0])) {
    for (let k = 1; k < tokens.length; k++) {
      const refusal = inspectTokens(tokens.slice(k), depth, cwd);
      if (refusal) return refusal;
      if (depth < 2 && /\s/.test(tokens[k])) {
        const nested = inspectCommand(tokens[k], depth + 1, true, cwd);
        if (nested) return nested;
      }
    }
    return null;
  }

  if (name !== 'gh') return null;

  const [command, ...afterCommand] = skipFlags(tokens.slice(1));
  const [subcommand] = skipFlags(afterCommand);
  if (command === 'pr' && (subcommand === 'create' || subcommand === 'new')) {
    return PR_CREATE_MESSAGE;
  }
  if (command === 'api') return checkApi(afterCommand);
  return null;
}

/**
 * Inspect one command segment, following one level of `sh -c` wrapping.
 *
 * @param {string} segment - A single command segment.
 * @param {number} depth - Current unwrapping depth.
 * @returns {string | null} A refusal message, or null to allow.
 */
function inspectSegment(segment, depth, cwd = process.cwd()) {
  const tokens = stripCommandPrefixes(tokenize(segment));
  if (tokens.length === 0) return null;

  const wrapped = readWrappedCommand(segment);
  if (wrapped !== null) return depth < 2 ? inspectCommand(wrapped, depth + 1, true, cwd) : null;

  return inspectTokens(tokens, depth, cwd);
}

/**
 * Whether a segment hands TEXT to a shell: `eval`, `ssh`, a shell with
 * `-c`/`-s` (also `-lc`), or a shell with no script file, which reads stdin
 * (piped into, `bash <<EOF`). `bash <script file>` runs a file, so a quoted
 * heredoc beside it stays data, unless the file is stdin (`/dev/stdin`), a
 * process substitution, or written by this same line. Same reading as
 * merge-guard.mjs `feedsAShell`, which explains each step.
 *
 * @param {string} segment - One command segment.
 * @param {Set<string>} [written] - Files the line writes (`writtenFiles`).
 * @param {string | null} [cwd] - The folder this segment runs in (null: unknown).
 * @param {string | null} [cwd] - The folder this segment runs in (null: unknown).
 * @returns {boolean} True when the segment runs text through a shell.
 */
function feedsAShell(segment, written = new Set(), cwd = process.cwd()) {
  const tokens = tokenize(segment);
  return tokens.some((token, index) => {
    const name = basename(token);
    if (!STDIN_SHELLS.has(name)) return false;
    if (name === 'eval' || name === 'ssh') return true;
    const rest = tokens.slice(index + 1);
    if (rest.some((arg) => /^-[a-zA-Z]*[cs][a-zA-Z]*$/.test(arg))) return true;
    for (let k = 0; k < rest.length; k++) {
      const arg = rest[k];
      if (arg.startsWith('<(')) return true;
      if (SHELL_FLAGS_WITH_VALUE.has(arg) || BARE_REDIRECTION.test(arg)) {
        k++;
        continue;
      }
      if (/^[-+]/.test(arg) || /^(\d*[<>]|&>)/.test(arg)) continue;
      return STDIN_DEVICE.test(arg) || wasWritten(written, arg, cwd);
    }
    return true;
  });
}

/**
 * Whether any segment of a line hands text to a shell (`feedsAShell`).
 *
 * @param {string[]} segments - The line's command segments.
 * @param {string} [cwd] - The folder the line starts in (the payload's cwd).
 * @returns {boolean} True when the line runs text through a shell.
 */
function lineFeedsAShell(segments, cwd = process.cwd()) {
  const written = writtenFiles(segments, cwd);
  const cwds = segmentCwds(segments, cwd);
  return segments.some((segment, index) => feedsAShell(segment, written, cwds[index]));
}

/** Shell operators that end one command, longest first. */
const SEGMENT_OPERATORS = ['&&', '||', '|&', ';', '|', '&', '\n'];

/**
 * Split a command line into the commands it runs, leaving out the lines of a
 * quoted heredoc body unless a shell executes it. Same reading as
 * merge-guard.mjs `commandSegments`, which explains each step.
 *
 * @param {string} command - Raw command line.
 * @param {boolean} strict - True when a shell will execute this text.
 * @returns {string[]} Non-empty, trimmed command segments.
 */
function commandSegments(command, strict, cwd = process.cwd()) {
  if (strict) return splitSegments(command);
  const masked = maskUnexpandedText(command);
  if (masked === null) return splitSegments(command);

  const segments = [];
  const keep = (start, end) => {
    if (masked.slice(start, end).trim()) segments.push(command.slice(start, end).trim());
  };
  let start = 0;
  let quote = null;
  for (let i = 0; i < masked.length; i++) {
    const char = masked[i];
    if (quote) {
      if (char === '\\' && quote === '"') i++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '\\') {
      i++;
      continue;
    }
    const operator = SEGMENT_OPERATORS.find((op) => masked.startsWith(op, i));
    if (operator) {
      keep(start, i);
      i += operator.length - 1;
      start = i + 1;
    }
  }
  keep(start, masked.length);
  return lineFeedsAShell(segments, cwd) ? splitSegments(command) : segments;
}

/**
 * Inspect a whole command line, including its substitutions.
 *
 * @param {string} command - Raw command line from the Bash tool.
 * @param {number} [depth] - Current unwrapping depth.
 * @param {boolean} [strict] - True when this text is run by a shell.
 * @returns {string | null} The first refusal message found, or null to allow.
 */
function inspectCommand(command, depth = 0, strict = false, cwd = process.cwd()) {
  if (!command) return null;

  const segments = commandSegments(command, strict, cwd);
  for (const segment of segments) {
    const refusal = inspectSegment(segment, depth, cwd);
    if (refusal) return refusal;
  }

  if (depth < 2 && lineFeedsAShell(segments, cwd)) {
    for (const segment of segments) {
      for (const token of tokenize(segment)) {
        if (!/\s/.test(token)) continue;
        const refusal = inspectCommand(token, depth + 1, true, cwd);
        if (refusal) return refusal;
      }
    }
  }

  if (depth < 2) {
    for (const body of extractSubstitutions(command)) {
      const refusal = inspectCommand(body, depth + 1, strict, cwd);
      if (refusal) return refusal;
    }
  }

  return null;
}

/**
 * Read the hook payload from stdin.
 *
 * @returns {Promise<string>} The raw payload.
 */
async function readStdin() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/**
 * Entry point: block the tool call with exit 2 + stderr, per the hook contract.
 *
 * @returns {Promise<void>} Resolves once the process decision is made.
 */
async function main() {
  try {
    const input = await readStdin();
    if (!input.trim()) process.exit(0);

    const payload = JSON.parse(input);
    if (payload.tool_name !== 'Bash') process.exit(0);

    const refusal = inspectCommand(
      payload.tool_input?.command,
      0,
      false,
      typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd()
    );
    if (refusal) {
      console.error(refusal);
      process.exit(2);
    }
    process.exit(0);
  } catch (error) {
    // Fail open: a guard that crashes must not block every bash command.
    console.error(`pr-create-guard error: ${error.message}`);
    process.exit(0);
  }
}

await main();
