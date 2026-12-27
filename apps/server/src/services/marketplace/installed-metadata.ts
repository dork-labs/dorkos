/**
 * Installed-package metadata sidecar.
 *
 * Each successfully installed package gets a `.dork/install-metadata.json`
 * file written by the {@link import('./installer/marketplace-installer.js').MarketplaceInstaller}
 * after the install flow completes. The sidecar is intentionally separate
 * from `.dork/manifest.json` (which is the immutable source manifest copied
 * from the package archive) so install-time provenance — which marketplace
 * we installed from, when, at which version, and (DOR-147) the source repo,
 * requested ref, and resolved commit SHA — is preserved without mutating
 * the canonical manifest.
 *
 * Used by the update flow to scope marketplace lookups, and by the routes
 * layer to surface install provenance to API clients.
 *
 * @module services/marketplace/installed-metadata
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { INSTALL_METADATA_POSIX_PATH, type PackageType, type SourceKey } from '@dorkos/marketplace';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { PERSONAL_MARKETPLACE_NAME } from '../marketplace-mcp/personal-marketplace.js';

/** Path to the install-metadata sidecar relative to an install root. */
export const INSTALL_METADATA_PATH = path.join('.dork', 'install-metadata.json');

/**
 * Sidecar metadata describing how and when a package was installed. Stored
 * separately from the immutable source manifest so provenance survives
 * marketplace upgrades and source repository churn.
 */
export interface InstallMetadata {
  /** Package name from the source manifest, captured at install time. */
  name: string;
  /**
   * The package's version at install time, resolved by Claude Code's chain
   * (`resolvePackageVersion`): the version the package declares, else its
   * marketplace entry's. Falls back to the manifest's version only when
   * neither states one — for a Claude-Code-only package that is the
   * synthesized `'0.0.0'`, which is why the update check reads the declared
   * version off disk rather than trusting this field.
   */
  version: string;
  /** Package type from the source manifest, captured at install time. */
  type: PackageType;
  /**
   * Marketplace source name the package was installed from. `undefined`
   * for direct git URL or local-path installs.
   */
  installedFrom?: string;
  /** ISO 8601 timestamp of the successful install. */
  installedAt: string;
  /** Snapshot equality marker for this project plugin's current install instance. */
  installGeneration?: string;
  /**
   * Canonical source repository the package was fetched from, recorded
   * exactly as the resolver already represents it — a bare `owner/repo`
   * for `github`-form entries, a full URL for `url`/`git-subdir` entries
   * and legacy direct-git-URL installs, or the marketplace's own source
   * URL for same-repo relative-path packages (DOR-147). `undefined` for
   * local-directory installs (`dorkos install ./path`), which have no
   * upstream repo, and for sidecars written before this field existed.
   */
  sourceRepo?: string;
  /**
   * Branch or tag explicitly requested at install time (e.g. `main`).
   * `undefined` when no ref was requested — the fetcher's implicit
   * default is never recorded here, so absence means "no ref requested,"
   * not "resolved to the default branch" — and for sidecars written
   * before this field existed.
   */
  sourceRef?: string;
  /**
   * Resolved commit SHA the package tree was fetched at (DOR-147),
   * enabling reinstall integrity checks. `undefined` for local-directory
   * installs, local (`file://`) relative-path marketplaces (where the
   * sentinel is filtered), installs where SHA resolution degraded to a
   * placeholder (e.g. offline `git ls-remote`), and sidecars written
   * before this field existed. Remote same-repo packages record the
   * marketplace repo's resolved commit SHA.
   */
  commitSha?: string;
  /**
   * The marketplace entry's `version` at install time. Absent when the entry
   * set none, for direct and local installs, and for sidecars written before
   * this field existed.
   */
  entryVersion?: string;
  /**
   * Where the package was fetched from, normalized by `sourceKeyOf`
   * (`@dorkos/marketplace`). The update check trusts "same commit, nothing
   * changed" only when this matches the source it looks up now. Absent for
   * local and `file://` installs and for sidecars written before this field
   * existed — which never short-circuit.
   */
  sourceKey?: SourceKey;
  /**
   * What is wrong with the package's npm libraries, kept verbatim so the
   * installed-package view can keep showing it with its remedy: install
   * problems (DOR-1341) or known security problems npm's audit found
   * (DOR-2395); never the line saying the audit couldn't check, which belongs
   * to that install's result only.
   *
   * Neither fails the install, so the package is on disk and usable, and the
   * state outlives the toast a person dismissed; nothing else on disk records
   * it. Absent or empty means nothing to report. A reinstall rewrites the
   * sidecar, so a repaired package stops reporting.
   */
  dependencyWarnings?: string[];
  /**
   * Absolute paths of the skill directories this install GENERATED for the
   * package's inline `schedules[]` declarations — the uninstall receipt.
   *
   * These sit outside the package's own install root (in the project's
   * `.agents/skills/` or the global `<dorkHome>/skills/`), so removing the
   * package does not remove them, and without a record of which ones were ours
   * there would be no safe way to find out later: a generated schedule is
   * indistinguishable from a person's own skill by location alone. Uninstall
   * reads this list before the package leaves disk and deletes exactly what is
   * on it (`flows/uninstall/uninstall.ts`).
   *
   * Only inline declarations appear here. A `skillRef` schedule is written into
   * a file the package itself ships, which uninstall removes wholesale.
   *
   * Absent means the install generated nothing, which is the case for every
   * package that declares no schedules and for every sidecar written before this
   * field existed.
   */
  generatedSchedulePaths?: string[];
  /**
   * The landed package's content hash (`lib/content-hash.ts`
   * `packageContentHash`), recorded at the install EVENT (DOR-2306). A
   * person's approval of a global package binds this, so it covers exactly
   * what arrived through the install or update channel. Absent for sidecars
   * written before this field existed: such a package is held back until a
   * person reviews it.
   */
  contentHash?: string;
  /**
   * What steered npm to exact library versions in the package as it arrived
   * (DOR-2393, `lib/npm-resolution.ts`): a fingerprint of its root lockfile,
   * shrinkwrap, `overrides` and shipped `node_modules`, taken in the same walk
   * as {@link contentHash}, before npm wrote into the copy. An update compares
   * its new version's with this one. Absent for sidecars written before this
   * field existed, which an update treats as changed.
   */
  npmResolutionFingerprint?: string;
}

/**
 * Read the install-metadata sidecar from an install root. Returns `null`
 * when the file is missing (e.g. older installs that pre-date the sidecar
 * format) or unparseable. Callers should treat `null` as "no provenance
 * available" and fall back to whatever they do for ambiguous installs.
 *
 * @param installRoot - Absolute path to the package install root.
 */
export async function readInstallMetadata(installRoot: string): Promise<InstallMetadata | null> {
  const metadataPath = path.join(installRoot, INSTALL_METADATA_PATH);
  try {
    return parseInstallMetadata(await readFile(metadataPath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * {@link readInstallMetadata} for an install inside a project: the file is read
 * within a size limit, and never through a symbolic link.
 *
 * @param installRoot - Absolute path to the package install root.
 */
export async function readContainedInstallMetadata(
  installRoot: string
): Promise<InstallMetadata | null> {
  try {
    const metadata = await readPackageFileWithin(
      installRoot,
      INSTALL_METADATA_POSIX_PATH,
      PACKAGE_TEXT_MAX_BYTES,
      'The install metadata'
    );
    return parseInstallMetadata(metadata);
  } catch {
    return null;
  }
}

/**
 * {@link readInstallMetadata} for a caller that must tell "no sidecar" from
 * "a sidecar I could not read". Returns `null` only when the file does not
 * exist; any other read failure, and a sidecar that does not parse, throws.
 * The package cache's sweep uses it: it may delete what an install records
 * only when it has actually read every record (DOR-2249).
 *
 * @param installRoot - Absolute path to the package install root.
 * @throws {Error} When the sidecar exists but cannot be read or parsed; the
 *   message names the file.
 */
export async function readInstallMetadataStrict(
  installRoot: string
): Promise<InstallMetadata | null> {
  const metadataPath = path.join(installRoot, INSTALL_METADATA_PATH);
  let raw: string;
  try {
    raw = await readFile(metadataPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Can't read ${metadataPath}: ${(err as Error).message}`, { cause: err });
  }
  let parsed: InstallMetadata | null = null;
  try {
    parsed = parseInstallMetadata(raw);
  } catch {
    // Falls through to the refusal below.
  }
  if (parsed === null) throw new Error(`Can't make sense of ${metadataPath}`);
  return parsed;
}

/**
 * Parse sidecar text into {@link InstallMetadata}, or `null` when it lacks a
 * required field.
 *
 * @throws {SyntaxError} When the text is not JSON.
 * @internal
 */
function parseInstallMetadata(raw: string): InstallMetadata | null {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.name !== 'string' || typeof obj.version !== 'string') return null;
  if (typeof obj.type !== 'string' || typeof obj.installedAt !== 'string') return null;
  return {
    name: obj.name,
    version: obj.version,
    type: obj.type as PackageType,
    installedFrom: typeof obj.installedFrom === 'string' ? obj.installedFrom : undefined,
    installedAt: obj.installedAt,
    ...(typeof obj.installGeneration === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        obj.installGeneration
      ) && {
        installGeneration: obj.installGeneration,
      }),
    sourceRepo: typeof obj.sourceRepo === 'string' ? obj.sourceRepo : undefined,
    sourceRef: typeof obj.sourceRef === 'string' ? obj.sourceRef : undefined,
    commitSha: typeof obj.commitSha === 'string' ? obj.commitSha : undefined,
    entryVersion: typeof obj.entryVersion === 'string' ? obj.entryVersion : undefined,
    sourceKey: parseSourceKey(obj.sourceKey),
    // Every element is checked, not just the array-ness: this string goes
    // straight onto a UI surface, and a sidecar is a file anything on the
    // machine can have written.
    dependencyWarnings:
      Array.isArray(obj.dependencyWarnings) &&
      obj.dependencyWarnings.every((w) => typeof w === 'string')
        ? (obj.dependencyWarnings as string[])
        : undefined,
    // Every element checked, like the warnings above and for a sharper reason:
    // these strings become paths that uninstall DELETES. A sidecar is a file
    // anything on the machine can have written, so a non-string element makes
    // the whole list untrustworthy rather than merely odd.
    generatedSchedulePaths:
      Array.isArray(obj.generatedSchedulePaths) &&
      obj.generatedSchedulePaths.every((p) => typeof p === 'string')
        ? (obj.generatedSchedulePaths as string[])
        : undefined,
    contentHash:
      typeof obj.contentHash === 'string' && /^sha256:[0-9a-f]{64}$/.test(obj.contentHash)
        ? obj.contentHash
        : undefined,
    ...(typeof obj.npmResolutionFingerprint === 'string' &&
      /^sha256:[0-9a-f]{64}$/.test(obj.npmResolutionFingerprint) && {
        npmResolutionFingerprint: obj.npmResolutionFingerprint,
      }),
  };
}

/**
 * Read a recorded {@link SourceKey} only when every field is a string. A
 * half-formed key is dropped rather than repaired: an absent key makes the
 * update check stage and compare, while a wrong one could let it wrongly
 * report "nothing changed".
 *
 * @param value - The raw `sourceKey` value from the sidecar.
 * @internal
 */
function parseSourceKey(value: unknown): SourceKey | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { cloneUrl, subpath, ref } = value as Record<string, unknown>;
  if (typeof cloneUrl !== 'string' || typeof subpath !== 'string' || typeof ref !== 'string') {
    return undefined;
  }
  return { cloneUrl, subpath, ref };
}

/**
 * Write the install-metadata sidecar to an install root. Creates the
 * `.dork/` directory if it does not already exist (defensive — install
 * flows always create it, but write-after-rename ordering means we
 * cannot rely on it being present in every code path).
 *
 * @param installRoot - Absolute path to the package install root.
 * @param metadata - The provenance metadata to persist.
 */
export async function writeInstallMetadata(
  installRoot: string,
  metadata: InstallMetadata
): Promise<void> {
  const metadataPath = path.join(installRoot, INSTALL_METADATA_PATH);
  await mkdir(path.dirname(metadataPath), { recursive: true });
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n', 'utf-8');
}

/**
 * Whether the package installed at this root came from somewhere but the person's own marketplace
 * (DOR-3969): its manifest and README are text someone outside the team wrote. `false` with no
 * install record, which is something a person or an agent here made.
 *
 * @param installRoot - The installed package's folder (an agent's home, say).
 */
export async function installedFromOutside(installRoot: string): Promise<boolean> {
  const metadata = await readInstallMetadata(installRoot);
  return metadata !== null && metadata.installedFrom !== PERSONAL_MARKETPLACE_NAME;
}
