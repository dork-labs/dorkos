/** CI-only entry: the child receives only an invented home and the host's executable search path. */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

async function main(): Promise<void> {
  if (process.env.CI !== 'true' || process.platform !== 'darwin')
    throw new Error('The public Chrome proof runs only on macOS CI.');
  const require = createRequire(import.meta.url);
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'dorkos-public-chrome-'));
  const evidence = path.resolve('browser-proof-artifacts');
  const home = path.join(scratch, 'home');
  await mkdir(home);
  await mkdir(evidence, { recursive: true });
  try {
    await promisify(execFile)(
      process.execPath,
      [
        '--import',
        require.resolve('tsx'),
        // `.mts`: it awaits at the top level, which needs an ES module, and this package's `.ts`
        // files load as CommonJS (DOR-4178).
        fileURLToPath(new URL('./local-browser-ci/public-chrome.mts', import.meta.url)),
      ],
      {
        timeout: 360000,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          DORK_HOME: path.join(home, '.dork'),
          CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
          DORKOS_TEST_RUNTIME: 'true',
          CI: 'true',
          DORKOS_PUBLIC_CHROME_ARTIFACTS: evidence,
          // '1' on scheduled and manual runs only: the live-site legs (desktop-smoke.yml).
          DORKOS_PUBLIC_CHROME_LIVE_SITES: process.env.DORKOS_PUBLIC_CHROME_LIVE_SITES ?? '',
        },
      }
    );
    console.log(
      'Public Chrome proof passed. Screenshots and UA records are in browser-proof-artifacts.'
    );
  } catch (error) {
    // Browser launch errors include command lines. Keep those out of shared logs.
    const failure = error as { stderr?: string };
    const safe = (failure.stderr ?? '')
      .split('\n')
      .filter((line) => !line.includes('--') && !line.includes('Command failed:'))
      .slice(-20)
      .join('\n');
    await writeFile(path.join(evidence, 'failure.txt'), safe);
    // Print the same filtered tail to the job log, so a flake can be read without downloading
    // the artifact (DOR-5619).
    console.error(`Public Chrome proof failed. Last lines of its output:\n${safe}`);
    const closeTiming = await describeCloseTiming(evidence);
    if (closeTiming) console.error(closeTiming);
    throw new Error('Public Chrome proof did not pass. Inspect the browser proof artifacts.', {
      cause: error,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
/**
 * Summarize the agent window's close from `agent-close-timing.ndjson`: when its context closed,
 * when the close resolved, and the budget the caller waited. Undefined when the file is absent.
 */
async function describeCloseTiming(evidence: string): Promise<string | undefined> {
  const raw = await readFile(path.join(evidence, 'agent-close-timing.ndjson'), 'utf8').catch(
    () => undefined
  );
  if (!raw) return undefined;
  const rows = raw
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          window?: number;
          phase?: string;
          elapsedMs?: number;
          responseTimeoutMs?: number;
        }
    );
  const at = (row: { elapsedMs?: number }) => `${Math.round(row.elapsedMs ?? 0)}ms`;
  return rows
    .filter((row) => row.phase !== 'close-start')
    .map(
      (row) =>
        `Agent window ${row.window} close: ${row.phase} at ${at(row)} (budget ${row.responseTimeoutMs}ms)`
    )
    .join('\n');
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
