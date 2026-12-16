import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const WATCHDOG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../lib/startup-watchdog.ts'
);

// A stand-in for the CLI: loads a "server" under the watchdog. A hanging load
// blocks the main thread (Atomics.wait) with no CPU use, the way the OpenSSL
// lock did, so no timer on that thread can run. `busy` loads slowly but keeps
// the CPU busy; `late` sits idle for a while, then finishes.
const FIXTURE = `
import { loadServerWatched } from ${JSON.stringify(WATCHDOG)};
const mode = process.env.FIXTURE_MODE;
const isRetry = Boolean(process.env.DORKOS_STARTUP_RETRY_OF);
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
await loadServerWatched(async () => {
  if (mode === 'hang-always' || (mode === 'hang-once' && !isRetry)) block();
  if (mode === 'late' && !isRetry) block(2500);
  if (mode === 'busy') { const until = Date.now() + 3000; while (Date.now() < until); }
}, { dorkHome: process.env.FIXTURE_HOME, limitMs: 1000 });
console.log(isRetry ? 'loaded on retry' : 'loaded');
console.log('retry marker left: ' + String(process.env.DORKOS_STARTUP_RETRY_OF !== undefined));
// In 'late' mode the first start stays up like a server. The retry fails a
// moment later (as on the instance lock the first start holds), which must
// not take the first start down with it.
if (mode === 'late' && !isRetry) setTimeout(() => {}, 5000);
if (mode === 'late' && isRetry) {
  (await import('node:fs')).writeFileSync(process.env.FIXTURE_HOME + '/retry.pid', String(process.pid));
  setTimeout(() => process.exit(1), 3000);
}
`;

const FIRED = /DorkOS did not finish loading in \d+ s\. Starting it again\./;

let dir: string;
let bundle: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'startup-watchdog-'));
  const entry = path.join(dir, 'fixture.ts');
  writeFileSync(entry, FIXTURE);
  bundle = path.join(dir, 'fixture.mjs');
  // Bundled like the shipped CLI: one ESM file, the worker inlined as a string.
  buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundle,
  });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(mode: string, home: string) {
  // eslint-disable-next-line no-restricted-syntax -- the child gets this process's whole environment
  const env: NodeJS.ProcessEnv = { ...process.env, FIXTURE_MODE: mode, FIXTURE_HOME: home };
  delete env.DORKOS_STARTUP_RETRY_OF;
  return spawnSync(process.execPath, [bundle], { env, encoding: 'utf8', timeout: 20_000 });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function logMessages(home: string): string[] {
  const file = path.join(home, 'logs', 'dorkos.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const entry = JSON.parse(line) as { level: string; tag: string; msg: string };
      expect(entry).toMatchObject({ level: 'error', tag: 'startup' });
      return entry.msg;
    });
}

// Each case runs real processes for a few seconds.
describe('loadServerWatched (startup freeze, item 66)', { timeout: 30_000 }, () => {
  it('stays out of the way of a load that finishes', () => {
    const home = path.join(dir, 'ok');
    const result = run('ok', home);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('loaded');
    expect(result.stderr).not.toContain('did not finish loading');
    expect(logMessages(home)).toEqual([]);
  });

  it('leaves a slow load alone while it keeps the CPU busy', () => {
    const home = path.join(dir, 'busy');
    const result = run('busy', home);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('loaded');
    expect(logMessages(home)).toEqual([]);
  });

  it('logs a hung load and starts DorkOS again', () => {
    const home = path.join(dir, 'hang-once');
    const result = run('hang-once', home);

    expect(result.error).toBeUndefined();
    expect(result.stderr).toMatch(FIRED);
    expect(result.stdout).toContain('loaded on retry');
    expect(result.stdout).toContain('retry marker left: false');
    // The stuck process ends once the retry exits.
    expect(result.signal).toBe('SIGKILL');
    expect(logMessages(home)).toEqual([expect.stringMatching(FIRED)]);
  });

  it('keeps the first start when it finishes after the retry began, and stops the retry', async () => {
    const home = path.join(dir, 'late');
    const result = run('late', home);

    expect(result.error).toBeUndefined();
    expect(result.stderr).toMatch(FIRED);
    // Not SIGKILLed when the retry exits: the retry was stopped first.
    expect(result.signal).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^loaded$/m);
    const retryPid = Number(readFileSync(path.join(home, 'retry.pid'), 'utf8'));
    await expect.poll(() => isRunning(retryPid), { timeout: 5_000 }).toBe(false);
  });

  it('retries once, then stops instead of looping', () => {
    const home = path.join(dir, 'hang-always');
    const result = run('hang-always', home);

    expect(result.error).toBeUndefined();
    expect(result.stdout).not.toContain('loaded');
    expect(result.signal).toBe('SIGKILL');
    expect(logMessages(home)).toEqual([
      expect.stringMatching(FIRED),
      expect.stringMatching(/did not finish loading in \d+ s\. It was stopped after one retry\./),
    ]);
  });
});
