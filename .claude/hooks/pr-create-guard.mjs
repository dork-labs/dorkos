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
 * while the local arming of the time refused `hold` and never lifted it, and 19 PRs sat for
 * 9 hours. scripts/open-pr.sh now holds every rule for opening a PR (the cap,
 * the computed labels, the provenance line, a hold only with a reason), pinned
 * by scripts/test-open-pr.sh. This guard is what makes it the only road.
 *
 * WHAT IT BLOCKS (dork-labs/dorkos only: open-pr.sh is this repo's road, and
 * other repos keep their own rules, e.g. the marketplace opens with
 * `gh pr create`)
 *   - `gh pr create` and its alias `gh pr new` that target dork-labs/dorkos:
 *     `-R`/`--repo` naming it (anywhere gh accepts it, in any case, as
 *     `owner/name`, `host/owner/name` or a URL), or `GH_REPO` naming it, or
 *     neither while the segment's folder has any git remote that points at it
 *     (`gh repo set-default` may pick any remote). Unknown fails closed: an
 *     unreadable `-R`, a `GH_REPO` it cannot read, a folder it cannot resolve
 *     (`cd $X`) or one git cannot list remotes for all count as dorkos.
 *   - `gh api` that POSTs to `.../pulls` (the REST create endpoint) of
 *     dork-labs/dorkos, or of `{owner}/{repo}` resolved as above: an explicit
 *     `-X POST`/`--method POST`, or no method at all with a field or
 *     `--input`, which gh sends as a POST.
 *   - `gh api graphql` whose query names the `createPullRequest` mutation, for
 *     any repo: its target is an opaque node id this hook cannot read.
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

import { execFileSync } from 'child_process';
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

/** The owner and name a REST create endpoint names: `[/]repos/<o>/<r>/pulls`. */
const REST_ENDPOINT_REPO = /^\/?repos\/([^/]+)\/([^/]+)\/pulls\/?(?:\?.*)?$/;

/** The one repository this guard holds to scripts/open-pr.sh. */
const GUARDED_REPO = 'dork-labs/dorkos';

/**
 * The `owner/name` a repo argument or remote URL names, lower-cased, or null
 * when it cannot be read: `owner/name`, `host/owner/name`, `https://host/owner/name`,
 * `git@host:owner/name` and `ssh://git@host/owner/name`, each with or without `.git`.
 *
 * @param {string} value - What gh or git was given.
 * @returns {string | null} The slug, or null.
 */
function repoSlug(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/\.git\/?$/i, '')
    .replace(/\/+$/, '');
  if (text === '' || /[\s$`{}]/.test(text)) return null;
  const scp = /^[^@/:]+@[^:/]+:(.+)$/.exec(text);
  const rest = scp ? scp[1] : text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, '');
  const parts = rest.split('/').filter(Boolean);
  if (parts.length < 2 || parts.length > 3) return null;
  const [owner, name] = parts.slice(-2);
  return `${owner}/${name}`.toLowerCase();
}

/**
 * Whether a repo value names the guarded repository. Unreadable counts as yes.
 *
 * @param {string} value - A `-R`, `GH_REPO` or endpoint value.
 * @returns {boolean} True when it is, or may be, dork-labs/dorkos.
 */
function namesGuardedRepo(value) {
  const slug = repoSlug(value);
  return slug === null || slug === GUARDED_REPO;
}

/**
 * Whether a folder's git remotes may point at the guarded repository: any
 * remote that does, a folder git cannot read, or no remote at all. Unknown
 * (null) counts as yes.
 *
 * @param {string | null} cwd - The folder the command runs in.
 * @returns {boolean} True to treat the command as aimed at dork-labs/dorkos.
 */
function folderTargetsGuardedRepo(cwd) {
  if (!cwd) return true;
  let out;
  try {
    out = execFileSync('git', ['-C', cwd, 'remote', '-v'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
  } catch {
    return true;
  }
  const urls = out
    .split('\n')
    .map((line) => line.split(/\s+/)[1])
    .filter(Boolean);
  if (urls.length === 0) return true;
  return urls.some((url) => namesGuardedRepo(url));
}

/**
 * The repository a gh command with no `-R` aims at: `GH_REPO` when the line
 * sets it (every value it sets must be readable and not dorkos), else the
 * folder's remotes. A line that mentions `GH_REPO` any other way fails closed.
 *
 * @param {string} line - The whole command line (for `GH_REPO`).
 * @param {string | null} cwd - The folder the segment runs in.
 * @returns {boolean} True to treat it as aimed at dork-labs/dorkos.
 */
function defaultTargetIsGuarded(line, cwd) {
  if (/\bGH_REPO\b/.test(line)) {
    const values = [...line.matchAll(/(?:^|[\s;&|(])GH_REPO=(\S+)/g)].map((m) =>
      m[1].replace(/^['"]|['"]$/g, '')
    );
    const mentions = (line.match(/\bGH_REPO\b/g) ?? []).length;
    if (values.length === 0 || values.length !== mentions) return true;
    return values.some((value) => namesGuardedRepo(value));
  }
  return folderTargetsGuardedRepo(cwd);
}

/**
 * The `-R`/`--repo` value among gh's arguments, `undefined` when none is given.
 *
 * @param {string[]} args - Arguments after `gh`.
 * @returns {string | undefined} The value ('' when the flag has none).
 */
function repoFlag(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '-R' || arg === '--repo') return args[index + 1] ?? '';
    if (arg.startsWith('--repo=')) return arg.slice('--repo='.length);
    if (/^-R./.test(arg)) return arg.slice(2);
  }
  return undefined;
}

/** The whole command line being judged, for `GH_REPO` (set once per payload). */
let currentLine = '';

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
 * @param {string | null} repoCwd - The folder the segment runs in (null: unknown).
 * @returns {string | null} A refusal message, or null to allow.
 */
function checkApi(args, repoCwd) {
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
  if (effective !== 'POST') return null;
  // A literal owner/name decides; `{owner}/{repo}` (or anything unreadable) is
  // whatever gh resolves it to, read the same way as a `gh pr create` with no -R.
  const named = REST_ENDPOINT_REPO.exec(endpoint);
  const literal = named !== null && !/[{}$`]/.test(`${named[1]}/${named[2]}`);
  const guarded = literal
    ? namesGuardedRepo(`${named[1]}/${named[2]}`)
    : defaultTargetIsGuarded(currentLine, repoCwd);
  return guarded ? PR_CREATE_MESSAGE : null;
}

/**
 * Decide whether an already-tokenized command opens a pull request.
 *
 * @param {string[]} tokens - Tokens of one command, prefixes stripped.
 * @param {number} depth - Current unwrapping depth.
 * @param {string} [cwd] - The folder the line starts in (for path reads).
 * @param {string | null} [repoCwd] - The folder this command runs in (null: unknown).
 * @returns {string | null} A refusal message, or null to allow.
 */
function inspectTokens(tokens, depth, cwd = process.cwd(), repoCwd = cwd) {
  if (tokens.length === 0) return null;
  const name = basename(tokens[0]);

  if (RUNNERS.has(name) || /^-|=/.test(tokens[0])) {
    for (let k = 1; k < tokens.length; k++) {
      const refusal = inspectTokens(tokens.slice(k), depth, cwd, repoCwd);
      if (refusal) return refusal;
      if (depth < 2 && /\s/.test(tokens[k])) {
        const nested = inspectCommand(tokens[k], depth + 1, true, cwd, repoCwd);
        if (nested) return nested;
      }
    }
    return null;
  }

  if (name !== 'gh') return null;

  const [command, ...afterCommand] = skipFlags(tokens.slice(1));
  const [subcommand] = skipFlags(afterCommand);
  if (command === 'pr' && (subcommand === 'create' || subcommand === 'new')) {
    const repo = repoFlag(tokens.slice(1));
    const guarded =
      repo === undefined ? defaultTargetIsGuarded(currentLine, repoCwd) : namesGuardedRepo(repo);
    return guarded ? PR_CREATE_MESSAGE : null;
  }
  if (command === 'api') return checkApi(afterCommand, repoCwd);
  return null;
}

/**
 * Inspect one command segment, following one level of `sh -c` wrapping.
 *
 * @param {string} segment - A single command segment.
 * @param {number} depth - Current unwrapping depth.
 * @param {string} [cwd] - The folder the line starts in (for path reads).
 * @param {string | null} [repoCwd] - The folder this segment runs in (null: unknown).
 * @returns {string | null} A refusal message, or null to allow.
 */
function inspectSegment(segment, depth, cwd = process.cwd(), repoCwd = cwd) {
  const tokens = stripCommandPrefixes(tokenize(segment));
  if (tokens.length === 0) return null;

  const wrapped = readWrappedCommand(segment);
  if (wrapped !== null) {
    return depth < 2 ? inspectCommand(wrapped, depth + 1, true, cwd, repoCwd) : null;
  }

  return inspectTokens(tokens, depth, cwd, repoCwd);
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
 * @param {string} [cwd] - The folder the line starts in (for path reads).
 * @param {string | null} [repoCwd] - The folder the text runs in, which picks the
 *   repo a `gh` with no `-R` targets (null: unknown, which counts as dorkos).
 * @returns {string | null} The first refusal message found, or null to allow.
 */
function inspectCommand(command, depth = 0, strict = false, cwd = process.cwd(), repoCwd = cwd) {
  if (!command) return null;

  const segments = commandSegments(command, strict, cwd);
  const repoCwds = segmentCwds(segments, repoCwd);
  for (const [index, segment] of segments.entries()) {
    const refusal = inspectSegment(segment, depth, cwd, repoCwds[index]);
    if (refusal) return refusal;
  }

  // Text a shell runs starts where the line started; a `cd` inside it is read there.
  if (depth < 2 && lineFeedsAShell(segments, cwd)) {
    for (const segment of segments) {
      for (const token of tokenize(segment)) {
        if (!/\s/.test(token)) continue;
        const refusal = inspectCommand(token, depth + 1, true, cwd, repoCwd);
        if (refusal) return refusal;
      }
    }
  }

  if (depth < 2) {
    for (const body of extractSubstitutions(command)) {
      const refusal = inspectCommand(body, depth + 1, strict, cwd, repoCwd);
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

    currentLine = String(payload.tool_input?.command ?? '');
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
