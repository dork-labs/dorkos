/**
 * Keeps agents off the shared `composio` command-line login (DOR-5645, part C).
 *
 * --help
 * Purpose: agents reach Linear only through the DorkOS Linear connection, never a
 *          shared `composio` command-line login; no agent folder holds one.
 * Runs in: the required `typecheck` job (repo-wide suite); by hand with --agents.
 * To fix:  point the doc at `connectors_execute_read` / `connectors_execute_write`
 *          and say "the `composio` command-line login" instead of a subcommand;
 *          for a login folder or key in an agent folder, tell the coordinator.
 * Usage:   pnpm exec tsx scripts/no-composio-cli/check-no-composio-cli.ts [--agents <dir>]
 * --help end
 *
 * Every DorkOS Code chat once reached Linear through one `composio` CLI login.
 * That path skipped DorkOS's guard and left no audit row. Linear now goes
 * through the DorkOS Linear connection (`connectors_execute_read` and
 * `connectors_execute_write`), so two things must not come back:
 *
 * 1. **An instruction.** No agent-facing doc (any AGENTS.md or CLAUDE.md,
 *    `.claude/`, `.agents/`, `.codex/`, `.dork/`, `contributing/`, `meta/`)
 *    grants a `Bash(composio…)` tool, tells an agent to run a `composio`
 *    subcommand, or picks a shared `--account dorkos` / `--account personal`.
 * 2. **A credential.** No agent folder holds a Composio login: a `.composio`
 *    folder (or a link to one), or a file that assigns a Composio key a real
 *    value.
 *
 * It reports paths and line numbers only, never the matched text: a hit may be
 * a key.
 *
 * Usage:
 *   pnpm exec tsx scripts/no-composio-cli/check-no-composio-cli.ts                 # this repo
 *   pnpm exec tsx scripts/no-composio-cli/check-no-composio-cli.ts --agents <dir>  # plus every agent folder under <dir>
 *
 * CI runs both halves over the repo (its docs, and its own `.dork/` folder)
 * through `scripts/no-composio-cli/__tests__/check-no-composio-cli.test.ts`, a
 * repo-wide suite, so the required `typecheck` job runs it. The `--agents` half
 * needs a real data directory, so it runs on the Mac that has one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { exitOnHelp } from '../lib/gate-help.mjs';

/** One finding: where it is, never what it says. */
export interface Finding {
  /** Path relative to the scanned root. */
  file: string;
  /** 1-based line, or 0 for a whole file or folder. */
  line: number;
  /** Which rule matched. */
  rule: 'cli-instruction' | 'composio-login-folder' | 'composio-key';
}

/** Agent-facing doc folders, relative to the repo root. Every file under one is read. */
export const INSTRUCTION_ROOTS = [
  '.claude/',
  '.agents/',
  '.codex/',
  '.dork/',
  'contributing/',
  'meta/',
] as const;

/** An AGENTS.md or CLAUDE.md at any depth (apps keep their own). */
const INSTRUCTION_FILE = /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/;

/** This check names the patterns it refuses, so it and its suite are exempt. */
const SELF = new Set([
  'scripts/no-composio-cli/check-no-composio-cli.ts',
  'scripts/no-composio-cli/__tests__/check-no-composio-cli.test.ts',
]);

/**
 * What counts as telling an agent to use the CLI. A doc that forbids it says
 * "the `composio` command-line login" and names no subcommand, so it passes;
 * "never run `composio execute`" is flagged, and is better written that way too.
 */
const CLI_INSTRUCTION = [
  // A tool grant: `allowed-tools: Bash(composio:*)`.
  /\bBash\(\s*composio\b/i,
  // A subcommand, bare or quoted, directly or behind one command group.
  /\bcomposio[`'"]?\s+(?:(?:tools|auth|connected-accounts|accounts)\s+)?(?:execute|exec|run|link|login)\b/i,
  // A shared account picked by name.
  /--account[\s=]+["']?(?:dorkos|personal)\b/i,
];
// Allowed on purpose: `.agents/flow/config.json`'s `"transport": "cli"`. The
// `/flow` plugin's code adapter still reaches Linear through the CLI until it
// gains a transport through the DorkOS Linear connection (DOR-5645 stays open
// for it). None of the patterns above matches it; when that transport lands,
// flip the config, add `"transport": "cli"` here, and move its line in the
// suite's clean table to the flagged table.

/**
 * A Composio key given a literal value. A placeholder (`$VAR`, `<key>`,
 * `your-key`, `xxx`, `...`, `placeholder`, `example`) or an empty value is not
 * a credential.
 */
const KEY_ASSIGNMENT =
  /COMPOSIO_API_KEY["']?\s*[=:]\s*["']?(?![$<{]|your|xxx|\.\.\.|changeme|placeholder|example)[A-Za-z0-9_-]{16,}/i;
/** The CLI's own key shape inside JSON (`"api_key": "ak_…"`). */
const KEY_JSON = /"api_key"\s*:\s*"ak_[A-Za-z0-9_-]{8,}"/;

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.turbo', '.next', 'coverage']);
const MAX_FILE_BYTES = 1024 * 1024;

/** Return whether a repo-relative path is an agent-facing doc this check reads. */
export function isInstructionPath(file: string): boolean {
  if (SELF.has(file)) return false;
  return INSTRUCTION_FILE.test(file) || INSTRUCTION_ROOTS.some((root) => file.startsWith(root));
}

/** Return the 1-based lines of `text` that tell an agent to use the CLI. */
export function findCliInstructionLines(text: string): number[] {
  const lines: number[] = [];
  text.split('\n').forEach((line, index) => {
    if (CLI_INSTRUCTION.some((pattern) => pattern.test(line))) lines.push(index + 1);
  });
  return lines;
}

/** Return whether `text` assigns a Composio key a real value. */
export function holdsComposioKey(text: string): boolean {
  return KEY_ASSIGNMENT.test(text) || KEY_JSON.test(text);
}

/** Scan the repo's tracked agent-facing docs for CLI instructions. */
export function scanRepoInstructions(repoRoot: string): Finding[] {
  const files = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((file) => file.length > 0 && isInstructionPath(file));
  const findings: Finding[] = [];
  for (const file of files) {
    const absolute = path.join(repoRoot, file);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) continue;
    for (const line of findCliInstructionLines(readFileSync(absolute, 'utf8'))) {
      findings.push({ file, line, rule: 'cli-instruction' });
    }
  }
  return findings;
}

/**
 * Walk one agent root for Composio login folders and key files. Symlinks are
 * not followed, but a link named `.composio` is itself a finding: it hands the
 * agent the login it points at.
 */
export function scanForCredentials(root: string): Finding[] {
  const findings: Finding[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      const file = path.relative(root, absolute);
      if (entry.name === '.composio' && (entry.isDirectory() || entry.isSymbolicLink())) {
        findings.push({ file, line: 0, rule: 'composio-login-folder' });
        continue;
      }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(absolute);
        continue;
      }
      if (!entry.isFile() || statSync(absolute).size > MAX_FILE_BYTES) continue;
      if (holdsComposioKey(readFileSync(absolute, 'utf8'))) {
        findings.push({ file, line: 0, rule: 'composio-key' });
      }
    }
  };
  if (existsSync(root)) walk(root);
  return findings;
}

/** Format one finding as `path[:line]  rule`, never with the matched text. */
export function formatFinding(finding: Finding): string {
  const where = finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
  return `${where}  ${finding.rule}`;
}

function main(argv: string[]): number {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const agentsIndex = argv.indexOf('--agents');
  const agentsRoot = agentsIndex >= 0 ? argv[agentsIndex + 1] : undefined;
  if (agentsIndex >= 0 && !agentsRoot) {
    console.error('--agents needs a folder, e.g. --agents ~/.dork/agents');
    return 2;
  }

  const findings = [
    ...scanRepoInstructions(repoRoot),
    ...scanForCredentials(path.join(repoRoot, '.dork')),
  ];
  const agentFindings = agentsRoot ? scanForCredentials(path.resolve(agentsRoot)) : [];

  if (findings.length === 0 && agentFindings.length === 0) {
    console.log('check-no-composio-cli: clean');
    return 0;
  }
  console.error(
    'check-no-composio-cli: agents must reach Linear through the DorkOS Linear connection, ' +
      'never a shared `composio` CLI login (DOR-5645). Paths only:'
  );
  for (const finding of findings) console.error(`  ${formatFinding(finding)}`);
  for (const finding of agentFindings) console.error(`  ${agentsRoot}/${formatFinding(finding)}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  exitOnHelp(import.meta.url);
  process.exit(main(process.argv.slice(2)));
}
