/**
 * A count-only dry run of the shell guard's rule for writes it can't read exactly (DOR-5469),
 * over the shell calls in this computer's Claude Code transcripts. It answers one question before
 * the rule is turned on: how many commands a day would it refuse that write nowhere near a
 * protected path.
 *
 *   pnpm --filter @dorkos/server shell-guard:dry-run -- --dork-home ~/.dork --days 14
 *
 * What it promises:
 *
 * - **Counts only.** It prints one JSON object of numbers per day and a summary. It never prints a
 *   command, a path, a name or an error message, and has no flag that would.
 * - **Writes nothing to disk.** Before any guard code loads, every `node:fs` call that writes,
 *   moves, removes or opens a file for writing is replaced with one that throws, so a stray write
 *   fails the run instead of happening.
 * - **No log file.** It never starts the server's logger, which is what opens one.
 * - **Reads only** each account's `projects/` transcripts (`~/.claude`, `~/.claudeN` and the rest
 *   of `listClaudeAccountFolderCandidates`) changed in the last `--days` days, and the folder names
 *   under `<dork-home>/agents`. Agents registered elsewhere aren't read; pass each with
 *   `--agent-home` to count their setup files too.
 *
 * OpenCode and Doe keep their shell calls in their own stores, which this doesn't read yet.
 *
 * @module server/scripts/shell-guard-dry-run
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import { isInstallSiblingName } from '@dorkos/shared/marketplace-schemas';

/** Every `node:fs` call that could change the disk, by name. */
const WRITERS = [
  'writeFile',
  'writeFileSync',
  'appendFile',
  'appendFileSync',
  'mkdir',
  'mkdirSync',
  'mkdtemp',
  'mkdtempSync',
  'rename',
  'renameSync',
  'rm',
  'rmSync',
  'rmdir',
  'rmdirSync',
  'unlink',
  'unlinkSync',
  'copyFile',
  'copyFileSync',
  'cp',
  'cpSync',
  'symlink',
  'symlinkSync',
  'link',
  'linkSync',
  'truncate',
  'truncateSync',
  'chmod',
  'chmodSync',
  'utimes',
  'utimesSync',
  'createWriteStream',
] as const;

/** Make every write through `node:fs` throw, here and in every module loaded after. */
function forbidWrites(): void {
  const refuse = () => {
    throw new Error('The dry run writes nothing to disk.');
  };
  const writable = fs as unknown as Record<string, unknown>;
  const promises = fs.promises as unknown as Record<string, unknown>;
  for (const name of WRITERS) {
    if (name in writable) writable[name] = refuse;
    if (name in promises) promises[name] = refuse;
  }
  // Opening a file is a write when its flags say so; reading stays open.
  const reads = (flags: unknown) =>
    flags === undefined || flags === 'r' || flags === fs.constants.O_RDONLY;
  const guarded =
    (open: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      // `open(path, callback)` has no flags: a read.
      const flags = typeof args[1] === 'function' ? undefined : args[1];
      if (!reads(flags)) refuse();
      return open(...args);
    };
  writable.openSync = guarded(fs.openSync.bind(fs) as (...args: unknown[]) => unknown);
  writable.open = guarded(fs.open.bind(fs) as (...args: unknown[]) => unknown);
  promises.open = guarded(fs.promises.open.bind(fs.promises) as (...args: unknown[]) => unknown);
  syncBuiltinESMExports();
}

/** Every transcript under `folder` changed since `since`, a few folders deep. */
function transcriptsUnder(folder: string, since: number, depth = 0): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return depth < 3 ? transcriptsUnder(full, since, depth + 1) : [];
    if (!entry.name.endsWith('.jsonl')) return [];
    try {
      return fs.statSync(full).mtimeMs >= since ? [full] : [];
    } catch {
      return [];
    }
  });
}

/** Each line of a file, read as a stream. */
async function* linesOf(file: string): AsyncGenerator<string> {
  const lines = createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }) });
  try {
    for await (const line of lines) yield line;
  } finally {
    lines.close();
  }
}

/** Where the run is, for the one line it prints if it stops: a stage name, never data. */
let stage = 'start';

/** An error by its class and file system code only: never its message, which may hold a path. */
function errorKind(err: unknown): string {
  const name = err instanceof Error ? err.constructor.name : typeof err;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z]+$/.test(code) ? `${name}/${code}` : name;
}

async function main(): Promise<void> {
  stage = 'write-tripwire';
  forbidWrites();
  stage = 'load';
  // Loaded only now, so the guard code sees the refusing `fs`.
  const { tallyCall, callsInLine, summarise } = await import('./shell-guard-dry-run-tally.js');
  const { listClaudeAccountFolderCandidates } =
    await import('../services/runtimes/claude-code/claude-config-dir.js');
  const { expandTilde } = await import('../lib/boundary.js');

  stage = 'setup';
  // `pnpm run x -- --flag` hands the script a literal `--` first.
  const argv = process.argv.slice(2);
  const { values } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: {
      'dork-home': { type: 'string' },
      days: { type: 'string', default: '14' },
      'agent-home': { type: 'string', multiple: true, default: [] },
      // A made-up home for the script's own test; the operator leaves it out.
      home: { type: 'string' },
    },
  });
  const dorkHome = values['dork-home'];
  if (!dorkHome) {
    process.stderr.write('Pass --dork-home, the DorkOS data folder (usually ~/.dork).\n');
    process.exit(2);
  }
  const days = Number(values.days);
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const home = values.home ?? expandTilde('~');
  const accounts = listClaudeAccountFolderCandidates(home);
  let agentFolders: string[] = [];
  try {
    agentFolders = fs
      .readdirSync(path.join(dorkHome, 'agents'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !isInstallSiblingName(entry.name))
      .map((entry) => path.join(dorkHome, 'agents', entry.name));
  } catch {
    // No agents folder: only the homes passed by hand.
  }
  const agentHomes = [...agentFolders, ...(values['agent-home'] ?? [])];
  const roots = {
    cwd: home,
    dorkHome,
    home,
    accounts,
    // Read only, never handed to a child.
    // eslint-disable-next-line no-restricted-syntax -- a dev script replaying what the guard sees, environment included
    env: process.env,
    agentHomes: () => agentHomes,
  };

  // The shell Claude Code runs commands in: its override when that names bash or zsh, else the
  // login shell. Anything else is unknown, and the forms that depend on it stay unclear (Z1).
  // eslint-disable-next-line no-restricted-syntax -- the shell's own variables, set by the system
  const named = path.basename(process.env.CLAUDE_CODE_SHELL || process.env.SHELL || '');
  const shell = named === 'zsh' || named === 'bash' ? named : 'unknown';
  const tally = {};
  let transcripts = 0;
  // A line or a file that can't be read is counted here, by stage and error kind, and skipped.
  const skipped: Record<string, number> = {};
  const skip = (where: string, err: unknown) => {
    const key = `${where}/${errorKind(err)}`;
    skipped[key] = (skipped[key] ?? 0) + 1;
  };
  for (const account of accounts) {
    stage = 'list-transcripts';
    for (const file of transcriptsUnder(path.join(account, 'projects'), since)) {
      transcripts += 1;
      let launchCwd: string | undefined;
      try {
        stage = 'read-transcript';
        for await (const line of linesOf(file)) {
          try {
            if (launchCwd === undefined) {
              const found = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
              if (found !== undefined) launchCwd = JSON.parse(`"${found}"`) as string;
            }
            for (const call of callsInLine(line, launchCwd ?? home)) {
              tallyCall(tally, call, roots, shell);
            }
          } catch (err) {
            skip('line', err);
          }
        }
      } catch (err) {
        skip('transcript', err);
      }
    }
  }
  stage = 'summarise';
  const summary = summarise(tally);
  stage = 'print';
  process.stdout.write(
    `${JSON.stringify({ days, shell, accounts: accounts.length, transcripts, skipped, summary, byDay: tally }, null, 2)}\n`
  );
}

void main().catch((err: unknown) => {
  // The stage and the error's kind only: its message could carry a path.
  process.stderr.write(`The dry run stopped at ${stage} (${errorKind(err)}).\n`);
  process.exit(1);
});
