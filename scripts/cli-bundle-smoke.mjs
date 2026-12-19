#!/usr/bin/env node
// Run the BUILT CLI bundle (packages/cli/dist/bin/cli.js) the way a person or a
// script does, and fail on the two ways its bundling has broken it.
//
//   node scripts/cli-bundle-smoke.mjs [path/to/cli.js]
//
// In CI it runs in the required `credential-free-build` job, right after that
// job builds the CLI, through scripts/run-credential-free.sh like every step
// there.
//
// 1. `dorkos config set`, then `config get`, round-trips a setting (DOR-5735).
//    The CLI is an ES bundle that inlines CommonJS packages, and those call
//    `require('http')`. Without a real `require` in scope esbuild's stand-in
//    throws `Dynamic require of "http" is not supported`, and from 0.150.0 to
//    0.157.0 every `config set` exited 1 and saved nothing. Unit tests run the
//    source, never the bundle, so only running the bundle catches it.
//
// 2. Loading the CLI makes no crypto.getHashes() call (startup freeze, item 66;
//    Batch 50). An ES `import` of `node:http` builds Node's ES facade for it,
//    which reads its `WebSocket` getter, which loads Node's undici, which calls
//    getHashes(). At startup that call can deadlock against Node's
//    CA-certificate loader and hang `dorkos` with no output.
//    packages/cli/scripts/bundle-guards/node-http-via-require-plugin.ts keeps it
//    off. `--version` loads the whole bundle and does nothing else, so a call
//    there is a call at import.
//
// The two fixes pull against each other (a `require` added for 1 must not
// bring back 2, and the reverse), which is why one script checks both.
//
// THE DATA DIRECTORY IS A THROWAWAY: a temp DORK_HOME outside the repo, with
// DORKOS_TEST_RUNTIME on. Nothing here starts a server or opens a port.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.resolve(process.argv[2] ?? path.join(repoRoot, 'packages/cli/dist/bin/cli.js'));
const tracePreload = path.join(repoRoot, 'scripts/lib/gethashes-trace.mjs');

if (!existsSync(cli)) {
  console.error(
    `cli-bundle smoke: ${cli} is missing. Build it first (pnpm exec turbo build --filter=dorkos).`
  );
  process.exit(1);
}

const home = mkdtempSync(path.join(tmpdir(), 'dorkos-cli-bundle-smoke-'));
const traceFile = path.join(home, 'gethashes-trace.txt');
const failures = [];

/** Run the CLI with the getHashes trace preloaded, in the throwaway home. */
function runCli(args) {
  rmSync(traceFile, { force: true });
  const result = spawnSync(process.execPath, ['--import', tracePreload, cli, ...args], {
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      DORK_HOME: home,
      DORKOS_TEST_RUNTIME: 'true',
      DO_NOT_TRACK: '1',
      GETHASHES_TRACE_FILE: traceFile,
    },
  });
  const trace = existsSync(traceFile) ? readFileSync(traceFile, 'utf8') : '';
  return { ...result, trace, label: `dorkos ${args.join(' ')}` };
}

function fail(run, why) {
  failures.push(
    `${run.label}: ${why}\n  exit: ${run.status ?? run.signal}\n` +
      `  stdout: ${run.stdout?.trim() || '(empty)'}\n  stderr: ${run.stderr?.trim() || '(empty)'}`
  );
}

try {
  const version = runCli(['--version']);
  if (version.status !== 0) fail(version, 'exited non-zero.');
  if (version.trace) {
    fail(version, `called crypto.getHashes() while loading the CLI:\n${version.trace}`);
  }

  const set = runCli(['config', 'set', 'logging.level', 'debug']);
  if (set.status !== 0) fail(set, 'exited non-zero, so the setting was not saved.');

  const get = runCli(['config', 'get', 'logging.level']);
  if (get.status !== 0) fail(get, 'exited non-zero.');
  else if (get.stdout.trim().split('\n').at(-1) !== 'debug') {
    fail(get, 'did not read back the value `config set` saved (expected "debug").');
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`cli-bundle smoke: ${failures.length} failure(s) in ${cli}\n`);
  console.error(failures.join('\n\n'));
  process.exit(1);
}
console.log(
  'cli-bundle smoke: config set/get round-trips, and loading the CLI calls no crypto.getHashes().'
);
