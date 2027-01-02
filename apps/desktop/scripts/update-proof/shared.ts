import { execFileSync } from 'child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { links } from '@dorkos/shared/links';
import type { LaunchedApp } from '../smoke-packaged';

/**
 * What the two update proofs share: `smoke-update.ts` on a Mac and `windows.ts`
 * beside this. Each lets a published release update itself to the build just
 * packaged, from a feed on this computer.
 */

/** How long the old app has to start, find, download and stage the update. */
const STAGE_BUDGET_MS = 6 * 60_000;

/** Pause between polls. */
const POLL_MS = 1_000;

/** Run a command and return its trimmed standard output. */
export function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf-8' }).trim();
}

/**
 * Poll until something is true.
 *
 * @param what - What is awaited, for the error message.
 * @param budgetMs - How long to keep asking.
 * @param check - Answers `null` until it holds. Throw to give up early.
 * @param app - An app that must stay running meanwhile, if there is one.
 * @returns The first answer that is not `null`.
 * @throws If the budget runs out or `app` exits.
 */
export async function waitFor<T>(
  what: string,
  budgetMs: number,
  check: () => T | null | Promise<T | null>,
  app?: LaunchedApp
): Promise<T> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const answer = await check();
    if (answer !== null) return answer;
    if (app?.exited) throw new Error(`The app exited (code ${app.exitCode}) before ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Timed out after ${budgetMs / 1000}s waiting until ${what}.`);
}

/**
 * The newest `vX.Y.Z` tag older than a version.
 *
 * @param tags - Release tags, in any order; anything but `vX.Y.Z` is ignored.
 * @param version - The version to stay below, as `X.Y.Z`.
 * @returns The tag, or `null` when none is older.
 * @internal Exported for testing.
 */
export function newestTagBelow(tags: string[], version: string): string | null {
  const parse = (text: string): number[] | null => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text);
    return match ? match.slice(1).map(Number) : null;
  };
  const compare = (a: number[], b: number[]): number =>
    a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  const limit = parse(version);
  if (!limit) throw new Error(`Not a plain X.Y.Z version: ${version}`);
  const older = tags
    .map((tag) => ({ tag, parts: parse(tag) }))
    .filter((entry): entry is { tag: string; parts: number[] } => entry.parts !== null)
    .filter((entry) => compare(entry.parts, limit) < 0)
    .sort((a, b) => compare(b.parts, a.parts));
  return older[0]?.tag ?? null;
}

/**
 * Download one file of the newest published release that is older than a version
 * and has that file. A release can go out without its Windows installer.
 *
 * @param version - The version to stay below.
 * @param suffix - How the file's name ends, such as `-x64.exe`.
 * @param dir - Where to put it.
 * @returns The file's path and the version it holds.
 */
export function fetchOlderRelease(
  version: string,
  suffix: string,
  dir: string
): { file: string; version: string } {
  const published =
    `.[] | select((.draft or .prerelease) | not) ` +
    `| select(any(.assets[]; .name | endswith("${suffix}"))) | .tag_name`;
  const tags = run('gh', [
    'api',
    `repos/${links.repoSlug}/releases?per_page=50`,
    '--jq',
    published,
  ]);
  const tag = newestTagBelow(tags.split(/\r?\n/), version);
  if (!tag) throw new Error(`No published release older than ${version} has a *${suffix}.`);
  run('gh', [
    ...['release', 'download', tag, '--repo', links.repoSlug],
    ...['--pattern', `*${suffix}`, '--dir', dir],
  ]);
  const name = readdirSync(dir).find((entry) => entry.endsWith(suffix));
  if (!name) throw new Error(`${tag} has no *${suffix}.`);
  return { file: path.join(dir, name), version: tag.slice(1) };
}

/** Serve the files in `dir` on a free local port. */
export async function serveFeed(dir: string): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    const name = path.basename(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = path.join(dir, name);
    if (!name || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Length': statSync(file).size });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/**
 * Point an installed app's updater at a local feed, keeping its cache folder's name.
 *
 * @param resources - The app's resources folder, which holds `app-update.yml`.
 * @param url - The feed's address.
 */
export function pointAtFeed(resources: string, url: string): void {
  const config = path.join(resources, 'app-update.yml');
  const cacheLine = readFileSync(config, 'utf-8')
    .split(/\r?\n/)
    .find((line) => line.startsWith('updaterCacheDirName:'));
  if (!cacheLine) throw new Error(`${config} names no updaterCacheDirName.`);
  writeFileSync(config, `provider: generic\nurl: ${url}\n${cacheLine}\n`);
}

/**
 * Answer the telemetry question "no" before the app first starts.
 *
 * CI turns telemetry off with `DO_NOT_TRACK`, but that switch also stops the
 * background update check these proofs wait for. So every channel is off in the
 * app's own settings too, and {@link allowUpdateChecks} can lift the switch.
 *
 * @param home - The home folder the app will use. It must hold no DorkOS data yet.
 */
export function turnTelemetryOff(home: string): void {
  const dir = path.join(home, '.dork');
  for (const name of ['config.json', 'dork.db']) {
    if (existsSync(path.join(dir, name))) {
      throw new Error(`${dir} already has a ${name}; this proof needs a clean home.`);
    }
  }
  mkdirSync(dir, { recursive: true });
  const telemetry = {
    userHasDecided: true,
    install: false,
    heartbeat: false,
    usage: false,
    errorReporting: false,
    aiMetadata: false,
    linkAnalyticsToAccount: false,
  };
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ version: 1, telemetry }, null, 2));
}

/**
 * Say whether the next app launched may look for updates on its own. Only the
 * old app's updating run may: the new app would ask GitHub, not the local feed.
 */
export function allowUpdateChecks(allowed: boolean): void {
  if (allowed) delete process.env.DO_NOT_TRACK;
  else process.env.DO_NOT_TRACK = '1';
}

/** Everything the app's updater has logged so far. */
export function readUpdaterLog(home: string): string {
  const file = path.join(home, '.dork', 'logs', 'updater.log');
  return existsSync(file) ? readFileSync(file, 'utf-8') : '';
}

/**
 * Wait until the old app holds the update, ready to install when it quits.
 *
 * @param home - The home folder the app uses.
 * @param line - What the updater logs at that point.
 * @param app - The old app.
 */
export async function waitUntilStaged(home: string, line: string, app: LaunchedApp): Promise<void> {
  await waitFor(
    'the update was staged',
    STAGE_BUDGET_MS,
    () => {
      const text = readUpdaterLog(home);
      const failure = text.split('\n').find((entry) => entry.includes('Update error'));
      if (failure) throw new Error(`The updater failed: ${failure}`);
      return text.includes(line) ? true : null;
    },
    app
  );
}
