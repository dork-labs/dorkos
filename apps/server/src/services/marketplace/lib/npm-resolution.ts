/**
 * Whether an update's new version changes which exact library versions npm
 * fetches (DOR-2393).
 *
 * The update confirm names the libraries a package declares, and a row's
 * Update asks first when one is new. But a package can also steer what npm
 * fetches for an unchanged name and range: a root `package-lock.json` or
 * `npm-shrinkwrap.json` pins each library to one tarball, a root `overrides`
 * entry in `package.json` replaces a library's spec anywhere in the tree, and
 * a shipped `node_modules` is used as it is. This module fingerprints those
 * four on each side and says whether the new version's differ from the
 * installed copy's.
 *
 * Shown, never bound: the content hash an approval carries already covers
 * the new version's lockfile, shrinkwrap, `package.json` and `node_modules`,
 * so a version whose files move after the yes is refused anyway. This only
 * decides whether the confirm opens at all.
 *
 * Fail closed: anything that cannot be read, and any installed file its
 * integrity check does not vouch for ({@link vouchesForFile}), counts as
 * changed. A new version that ships none of the four changes nothing here.
 * An installed `node_modules`, and a lockfile npm wrote, are installer-owned
 * paths the installed-files record does not hash, so for them a vouch says
 * only that the install as a whole checked clean.
 *
 * Files are read inside the package only: a link is never followed
 * (`readPackageFileBytesWithin`, `hashTree`).
 *
 * @module services/marketplace/lib/npm-resolution
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readPackageFileBytesWithin } from '@dorkos/shared/bounded-read';
import { vouchesForFile, type InstallIntegrity } from '@dorkos/shared/marketplace-schemas';
import { EFFECT_BEARING_PATHS } from '@dorkos/marketplace';
import { hashTree } from './content-hash.js';
import { lstatChain } from './records/tree-scan.js';

/** The root files npm takes exact versions from, in the order they are folded. */
export const NPM_PIN_FILES = ['package-lock.json', 'npm-shrinkwrap.json'] as const;

/** A shipped library folder npm uses as it is. */
const NODE_MODULES = 'node_modules';

/** The largest lockfile or `package.json` read, in bytes. A bigger one counts as changed. */
export const NPM_RESOLUTION_FILE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A part that cannot be read, so it can never be shown to be the same. No
 * digest or sorted JSON starts with a NUL, so it is never a real part.
 */
const UNREADABLE = '\0unreadable';

/** One side's part: `null` for absent, a digest (or {@link UNREADABLE}) for present. */
type Part = string | null;

/** One side's four parts, and the installed files each one depends on. */
interface ResolutionParts {
  parts: Record<string, Part>;
  /** Root-relative files that must be vouched for, on the installed side. */
  files: string[];
}

/** A root file's SHA-256, `null` when absent, unreadable for anything but a regular file. */
async function fileDigest(root: string, rel: string): Promise<Part> {
  const { kind } = await lstatChain(root, rel);
  if (kind === 'missing') return null;
  if (kind !== 'file') return UNREADABLE;
  try {
    const bytes = await readPackageFileBytesWithin(
      root,
      rel,
      NPM_RESOLUTION_FILE_MAX_BYTES,
      `The package's ${rel}`
    );
    return createHash('sha256').update(bytes).digest('hex');
  } catch {
    return UNREADABLE;
  }
}

/** JSON with every object's keys sorted, so key order never reads as a change. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${sortedJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The root `package.json`'s `overrides` as sorted JSON; `null` without any. */
async function overridesOf(root: string): Promise<Part> {
  const rel = EFFECT_BEARING_PATHS.npmManifest;
  const { kind } = await lstatChain(root, rel);
  if (kind === 'missing') return null;
  if (kind !== 'file') return UNREADABLE;
  try {
    const bytes = await readPackageFileBytesWithin(
      root,
      rel,
      NPM_RESOLUTION_FILE_MAX_BYTES,
      "The package's package.json"
    );
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const overrides = (parsed as { overrides?: unknown }).overrides;
    return overrides === undefined ? null : sortedJson(overrides);
  } catch {
    return UNREADABLE;
  }
}

/** A root `node_modules` tree's hash; links in it are never followed. */
async function nodeModulesDigest(root: string): Promise<Part> {
  const { kind } = await lstatChain(root, NODE_MODULES);
  if (kind === 'missing') return null;
  if (kind !== 'dir') return UNREADABLE;
  return hashTree(path.join(root, NODE_MODULES)).catch(() => UNREADABLE);
}

/**
 * Read one side's parts.
 *
 * @param root - The package root.
 * @param withNodeModules - Whether to read `node_modules`. An installed copy's
 *   is what npm wrote there, so it is read only when the new version ships one.
 */
async function partsOf(root: string, withNodeModules: boolean): Promise<ResolutionParts> {
  const [lock, shrinkwrap, overrides, nodeModules] = await Promise.all([
    fileDigest(root, NPM_PIN_FILES[0]),
    fileDigest(root, NPM_PIN_FILES[1]),
    overridesOf(root),
    withNodeModules ? nodeModulesDigest(root) : Promise.resolve(null),
  ]);
  const parts = { lock, shrinkwrap, overrides, nodeModules };
  const files = [
    ...(lock !== null ? [NPM_PIN_FILES[0]] : []),
    ...(shrinkwrap !== null ? [NPM_PIN_FILES[1]] : []),
    ...(overrides !== null ? [EFFECT_BEARING_PATHS.npmManifest] : []),
    ...(nodeModules !== null ? [NODE_MODULES] : []),
  ];
  return { parts, files };
}

/** Whether any part is present. */
function shipsAny(parts: Record<string, Part>): boolean {
  return Object.values(parts).some((part) => part !== null);
}

/** One digest over all four parts; `null` when any part could not be read. */
function fingerprintOf(parts: Record<string, Part>): string | null {
  const hash = createHash('sha256');
  for (const [name, part] of Object.entries(parts)) {
    if (part === UNREADABLE) return null;
    hash.update(`${name}\0${part ?? '-'}\n`, 'utf8');
  }
  return hash.digest('hex');
}

/**
 * Whether the new version changes which exact library versions npm fetches:
 * it ships a root lockfile, shrinkwrap, `overrides` or `node_modules`, and
 * those differ from the installed copy's, or the installed copy's are not
 * vouched for by its integrity check. A new version that ships none of them
 * gives `false`.
 *
 * @param nextRoot - The new version's staged package.
 * @param installRoot - The installed copy.
 * @param integrity - The installed copy's integrity, when verification answered.
 */
export async function npmResolutionChanged(
  nextRoot: string,
  installRoot: string,
  integrity: InstallIntegrity | undefined
): Promise<boolean> {
  const nextNodeModules = await lstatChain(nextRoot, NODE_MODULES);
  const withNodeModules = nextNodeModules.kind !== 'missing';
  const next = await partsOf(nextRoot, withNodeModules);
  if (!shipsAny(next.parts)) return false;
  const installed = await partsOf(installRoot, withNodeModules);
  if (!installed.files.every((file) => vouchesForFile(integrity, file))) return true;
  const nextPrint = fingerprintOf(next.parts);
  const installedPrint = fingerprintOf(installed.parts);
  return nextPrint === null || installedPrint === null || nextPrint !== installedPrint;
}
