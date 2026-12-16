/**
 * Read the official-release build stamps this server's build carries (ADR
 * 261122-133041, "How the build channel is known").
 *
 * A stamp is `dist/build-stamps/<channel>.json`, beside the `dist/server/`
 * folder the server bundle runs from, in both the npm package and the desktop
 * app. Only the official release workflows write one
 * (`packages/cli/scripts/build-stamp.ts` says which, and how), so a source
 * build, a local pack, a local image or a local desktop package carries none
 * and the per-build telemetry default stays off there.
 *
 * This module only reads. Whether a stamp agrees with the install kind is
 * decided in one place, `resolveChannelDefault` in
 * `@dorkos/shared/telemetry-consent`.
 *
 * A server running from TypeScript source never reads one: it is a checkout,
 * and a checkout is off whatever sits on disk.
 *
 * @module lib/distribution/build-stamp
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Type-only, so this module loads with no built `@dorkos/shared` (the repo
// scripts suite imports it to check what the release writer writes).
import type { BuildStampChannel } from '@dorkos/shared/telemetry-consent';

declare const __CLI_VERSION__: string | undefined;

/**
 * The channels a stamp may name: `BUILD_STAMP_CHANNELS` from
 * `@dorkos/shared/telemetry-consent`, repeated here so this module needs no
 * runtime import. `__tests__/build-stamp.test.ts` holds the two lists equal.
 *
 * @internal Exported for testing.
 */
export const STAMP_CHANNELS = [
  'npm',
  'desktop',
  'docker',
] as const satisfies readonly BuildStampChannel[];

/** The folder, inside a build's `dist/`, that holds its stamps. */
const BUILD_STAMP_DIRECTORY = 'build-stamps';

/** One stamp, as written by an official release workflow. */
export interface BuildStamp {
  /** The release channel that wrote it. */
  readonly channel: BuildStampChannel;
  /** The release version it was written for. Recorded for people; never decides anything. */
  readonly version: string;
}

/**
 * Parse one stamp file's text, or `null` when it is not a well-formed stamp for
 * the channel its file is named after. A stamp that names another channel is
 * refused, so a renamed file cannot move a build from one channel to another.
 *
 * @param text - The file's text.
 * @param channel - The channel its file name says.
 * @internal Exported for testing.
 */
export function parseBuildStamp(text: string, channel: BuildStampChannel): BuildStamp | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.v !== 1 || record.channel !== channel) return null;
  if (typeof record.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(record.version)) return null;
  return { channel, version: record.version };
}

/**
 * Read every well-formed stamp in a build's `dist/` folder. A missing folder,
 * a missing file or an unreadable one is simply no stamp.
 *
 * @param distDirectory - The build's `dist/`.
 * @param readFile - Reads a file as UTF-8; the real one by default.
 * @internal Exported for testing.
 */
export function readBuildStamps(
  distDirectory: string,
  readFile: (file: string) => string = (file) => fs.readFileSync(file, 'utf8')
): BuildStamp[] {
  const stamps: BuildStamp[] = [];
  for (const channel of STAMP_CHANNELS) {
    let text: string;
    try {
      text = readFile(path.join(distDirectory, BUILD_STAMP_DIRECTORY, `${channel}.json`));
    } catch {
      continue;
    }
    const stamp = parseBuildStamp(text, channel);
    if (stamp) stamps.push(stamp);
  }
  return stamps;
}

let cached: readonly BuildStamp[] | undefined;

/**
 * The stamps this running server's build carries. Read once: a build's files
 * do not change under a running process. Empty from source.
 */
export function currentBuildStamps(): readonly BuildStamp[] {
  if (cached) return cached;
  if (typeof __CLI_VERSION__ === 'undefined') {
    cached = [];
    return cached;
  }
  // The bundle runs from `dist/server/`, so its `dist/` is one folder up.
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  cached = readBuildStamps(dist);
  return cached;
}
