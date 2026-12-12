/**
 * Whether an update's new version changes which exact library versions npm
 * fetches (DOR-2393).
 *
 * The update confirm names the libraries a package declares directly, and a
 * row's Update asks first when one is new. A package can also steer what npm
 * fetches for an unchanged name and range: a root `package-lock.json` or
 * `npm-shrinkwrap.json` pins each library to one tarball, a root `overrides`
 * entry in `package.json` replaces a library's spec anywhere in the tree, and
 * a shipped `node_modules` is used as it is.
 *
 * ## The rule
 *
 * A fingerprint of those four is taken from the STAGED package, as it came
 * through the channel and before npm writes into it, in the same walk as the
 * content hash ({@link NpmResolutionCollector} rides `packageContentHash`'s
 * `onFile`). The install records it in its install metadata
 * (`npmResolutionFingerprint`); a package that ships none of the four records
 * {@link NPM_RESOLUTION_NONE}. An update check takes the new version's the
 * same way and compares ({@link npmResolutionChanged}):
 *
 * - the new version ships none of the four: `false`;
 * - otherwise `true` when its fingerprint differs from the recorded one, when
 *   there is no recorded one (an install made before this was recorded), when
 *   the install did not check clean (its integrity check found changes, was
 *   cut short, or did not answer), or when any part could not be read.
 *
 * The installed folder's own lockfile and `node_modules` are never read: npm
 * rewrites both, and the installed-files record does not hash them.
 * Dropping a shipped lockfile is not flagged: npm then resolves afresh within
 * the declared ranges, which the library list already shows.
 *
 * Shown, never bound: the content hash an approval carries already covers the
 * new version's lockfile, shrinkwrap, `package.json` and `node_modules`, so a
 * version whose files move after the yes is refused anyway. This only decides
 * whether the confirm opens and what it says.
 *
 * @module services/marketplace/lib/npm-resolution
 */
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { vouchesForFile, type InstallIntegrity } from '@dorkos/shared/marketplace-schemas';
import { EFFECT_BEARING_PATHS } from '@dorkos/marketplace';
import type { PackageContentFile } from './content-hash.js';
import { lstatChain } from './records/tree-scan.js';

/**
 * The root files npm takes exact versions from, in npm's precedence order (a
 * shrinkwrap wins when both are shipped); other readers rely on this order.
 */
export const NPM_PIN_FILES = ['npm-shrinkwrap.json', 'package-lock.json'] as const;

/** A shipped library folder npm uses as it is. */
const NODE_MODULES = 'node_modules';

/** The install metadata, as the integrity check names it. */
const INSTALL_METADATA = '.dork/install-metadata.json';

/**
 * A part that cannot be read, so it can never be shown to be the same. No
 * digest or sorted JSON starts with a NUL, so it is never a real part.
 */
const UNREADABLE = '\0unreadable';

/** One part: `null` for absent, a digest or sorted JSON (or {@link UNREADABLE}) for present. */
type Part = string | null;

/** One digest over the four parts, in a fixed order. */
function fingerprintOf(parts: readonly [string, Part][]): string {
  const hash = createHash('sha256');
  for (const [name, part] of parts) hash.update(`${name}\0${part ?? '-'}\n`, 'utf8');
  return `sha256:${hash.digest('hex')}`;
}

/**
 * The fingerprint of a package that ships none of the four.
 *
 * @internal Exported for testing.
 */
export const NPM_RESOLUTION_NONE = fingerprintOf([
  ['lock', null],
  ['shrinkwrap', null],
  ['overrides', null],
  ['nodeModules', null],
]);

/** One staged package's steering files, read. */
export interface NpmResolution {
  /** Whether it ships any of the four. */
  ships: boolean;
  /** Its fingerprint; `null` when a part could not be read. */
  fingerprint: string | null;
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
    const text = await readPackageFileWithin(
      root,
      rel,
      PACKAGE_TEXT_MAX_BYTES,
      "The package's package.json"
    );
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const overrides = (parsed as { overrides?: unknown }).overrides;
    return overrides === undefined ? null : sortedJson(overrides);
  } catch {
    return UNREADABLE;
  }
}

/**
 * Collects a staged package's steering files from the content hash's own
 * walk, so nothing is read twice: pass {@link NpmResolutionCollector.onFile}
 * to `packageContentHash`, then call {@link NpmResolutionCollector.finish}.
 * The walk never follows a link; a root lockfile or `node_modules` that is a
 * link (or anything but a file or folder) is unreadable, never absent.
 */
export class NpmResolutionCollector {
  private readonly pins = new Map<string, string>();
  private readonly modules = createHash('sha256');
  /** What {@link finish} read, kept so a second call gives the same answer. */
  private finished?: Promise<NpmResolution>;

  /** Receives each file the content hash folds, in path order. */
  readonly onFile = (file: PackageContentFile): void => {
    if ((NPM_PIN_FILES as readonly string[]).includes(file.path)) {
      this.pins.set(file.path, file.hash);
    } else if (file.path.startsWith(`${NODE_MODULES}/`)) {
      this.modules.update(`${file.path}\0${file.executable ? 'x' : '-'}\0${file.hash}\n`, 'utf8');
    }
  };

  /**
   * The package's steering files, once its content hash has been taken. Read
   * once: a later call, for any root, gives the first call's answer.
   *
   * A root entry whose name matches a steering file only ignoring case (say
   * `Node_Modules`) makes that part unreadable, on every file system: npm on
   * a case-insensitive disk reads it as the real name, and the walk folds it
   * under its own spelling.
   *
   * @param root - The staged package root the walk covered.
   */
  finish(root: string): Promise<NpmResolution> {
    this.finished ??= this.read(root);
    return this.finished;
  }

  /** {@link finish}, the first time. */
  private async read(root: string): Promise<NpmResolution> {
    const entries = await readdir(root).catch(() => [] as string[]);
    const otherCase = (name: string): boolean =>
      entries.some((entry) => entry !== name && entry.toLowerCase() === name.toLowerCase());
    const pin = async (rel: string): Promise<Part> => {
      if (otherCase(rel)) return UNREADABLE;
      const { kind } = await lstatChain(root, rel);
      if (kind === 'missing') return null;
      return kind === 'file' ? (this.pins.get(rel) ?? UNREADABLE) : UNREADABLE;
    };
    const nodeModules = async (): Promise<Part> => {
      if (otherCase(NODE_MODULES)) return UNREADABLE;
      const { kind } = await lstatChain(root, NODE_MODULES);
      if (kind === 'missing') return null;
      return kind === 'dir' ? this.modules.digest('hex') : UNREADABLE;
    };
    const parts: [string, Part][] = [
      // Keyed by file name, never by position in NPM_PIN_FILES.
      ['lock', await pin('package-lock.json')],
      ['shrinkwrap', await pin('npm-shrinkwrap.json')],
      ['overrides', await overridesOf(root)],
      ['nodeModules', await nodeModules()],
    ];
    return {
      ships: parts.some(([, part]) => part !== null),
      fingerprint: parts.some(([, part]) => part === UNREADABLE) ? null : fingerprintOf(parts),
    };
  }
}

/**
 * Whether an update's new version changes which exact library versions npm
 * fetches (the module's rule): `false` when it ships none of the four, else
 * `true` unless its fingerprint matches the one the install recorded and the
 * install checked clean.
 *
 * @param next - The new version's steering files, from its staged package.
 * @param recorded - The fingerprint the install recorded, when there is one.
 * @param integrity - The installation's integrity, when verification answered.
 */
export function npmResolutionChanged(
  next: NpmResolution,
  recorded: string | undefined,
  integrity: InstallIntegrity | undefined
): boolean {
  if (!next.ships) return false;
  if (next.fingerprint === null || recorded === undefined) return true;
  if (!vouchesForFile(integrity, INSTALL_METADATA)) return true;
  return next.fingerprint !== recorded;
}
