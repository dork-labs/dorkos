/**
 * Write an official-release build stamp (ADR 261122-133041, "How the build
 * channel is known").
 *
 *   node --experimental-strip-types packages/cli/scripts/build-stamp.ts <dist-dir> <channel> <version>
 *
 * A stamp is one small file, `<dist-dir>/build-stamps/<channel>.json`, holding
 * `{"v":1,"channel":"<channel>","version":"<version>"}`. The server reads it
 * from beside its own bundle (`apps/server/src/lib/distribution/build-stamp.ts`)
 * and the per-build telemetry default applies only when its channel agrees with
 * the install kind.
 *
 * ONLY the official release workflows call this, each for its own channel:
 *
 * - `npm`: `release-publish.yml`, through main's `release-cli.ts`, into the
 *   CLI's `dist/` after the build and before the pack.
 * - `desktop`: `desktop-release.yml`, into `apps/desktop/dist/` after the build
 *   and before electron-builder packages it.
 * - `docker`: `publish-docker.yml` on the `runtime` image only. The Dockerfile
 *   writes the same JSON itself when that workflow passes
 *   `DORKOS_BUILD_STAMP=docker`; its default writes nothing.
 *
 * Nothing else writes one: not `pnpm build`, `npm pack`, the repo's pack
 * scripts, a local `docker build` or a local electron-builder run. So every
 * build made outside those workflows sends nothing by default. A fork that
 * copies the stamp on purpose cannot be stopped; the stamp stops accidents.
 *
 * No dependencies, and erasable TypeScript only, so main's copy can run against
 * a release checkout it treats as data, before anything is installed.
 *
 * @module packages/cli/scripts/build-stamp
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The channels a stamp may name. Mirrors `BUILD_STAMP_CHANNELS` in `@dorkos/shared/telemetry-consent`. */
export const STAMP_CHANNELS = ['npm', 'desktop', 'docker'] as const;

/** The folder, inside a build's `dist/`, that holds its stamps. */
export const STAMP_DIRECTORY = 'build-stamps';

/**
 * The stamp's exact bytes for one channel and version.
 *
 * @param channel - The release channel.
 * @param version - The release version, `X.Y.Z`.
 */
export function buildStampJson(channel: string, version: string): string {
  if (!(STAMP_CHANNELS as readonly string[]).includes(channel))
    throw Error(`Unknown build stamp channel: ${channel}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error(`Not a release version: ${version}`);
  return JSON.stringify({ v: 1, channel, version }) + '\n';
}

/**
 * Write the stamp into a build's `dist/` folder.
 *
 * @param distDirectory - The build's `dist/`, beside its `server/` bundle folder.
 * @param channel - The release channel.
 * @param version - The release version.
 * @returns The stamp file's path.
 */
export function writeBuildStamp(distDirectory: string, channel: string, version: string): string {
  const json = buildStampJson(channel, version);
  const directory = join(distDirectory, STAMP_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${channel}.json`);
  writeFileSync(file, json);
  return file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dist, channel, version] = process.argv.slice(2);
  if (!dist || !channel || !version)
    throw Error('Usage: write-build-stamp.ts <dist-dir> <channel> <version>');
  console.log(`Wrote ${writeBuildStamp(resolve(dist), channel, version)}`);
}
