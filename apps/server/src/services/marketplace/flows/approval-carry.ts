/**
 * One plugin update asks once, not twice (DOR-4987): the files half. An
 * approved update may move a mini app's approval to the files it lands
 * (`extensions/pin/update-carry.ts` decides which, and writes it). This half
 * holds the landed files to what the person approved:
 *
 * - **The approved package, in memory.** Before the update's uninstall half,
 *   the staged package is hashed file by file, and those hashes must fold to
 *   exactly the content hash the person approved on the update card. Nothing
 *   later reads the package or an install record from disk to decide.
 * - **What the person keeps.** At the same moment, every file and link in the
 *   plugin folder is hashed, while the folder still hashes to the approved
 *   pin before and after.
 * - **Only an update a person approved on its card plans.** `installer/update.ts`
 *   plans only for a request held to that content hash, carrying a
 *   {@link PersonCardYes}, for exactly the folder the update check found
 *   (DOR-5660); the plan is an {@link ApprovalCarry} instance, so no request
 *   body can stand in for one.
 * - **Nothing unseen landed.** After the move, the folder must hash to the
 *   digest the installer took of the staged copy, and every file in it must be
 *   byte-identical (with the same execute bit) to a file the package shipped
 *   or to one the person kept. Only what npm generates is left out
 *   ({@link OWNED_PATH_CANDIDATES}): it comes from the hashed `package.json`
 *   and lockfile with scripts off, which is the dependency residual the update
 *   card states. A file DorkOS rewrote while staging (a `.dork-new` copy, a
 *   `skillRef` schedule written into a skill) matches neither, so it stops the
 *   carry, and the mini app asks in Activity as before.
 *
 * Move, check and pin run between the extension manager's scans
 * ({@link UpdateApprovalsPort.land}), so no scan sees the new files first. An
 * install that rolls back after that puts the old pins back
 * ({@link LandedCarry.revert}).
 *
 * @module services/marketplace/flows/approval-carry
 */
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';
import { packageContentEntries } from '../lib/content-hash.js';
import { coveredTreeOf, installFolderDigest } from '../lib/install-digest.js';
import { OWNED_PATH_CANDIDATES } from '../lib/records/installed-files.js';
import { fileSha256Hex, isAtOrUnder } from '../lib/records/tree-scan.js';
import { appReachOf } from '../preview/app-reach.js';

/** One approval an update may carry, as planned. */
export interface PlannedApproval {
  /** The stored approval, exactly as it stood when planned. */
  source: ExtensionApprovedSource;
  /** The folder of the copy in the updated plugin. */
  copyPath: string;
  /**
   * The manifest version of exactly the files the approval was pinned to,
   * when the last scan saw them, so a carried yes keeps naming the version
   * the person allowed (DOR-4984). Display only.
   */
  approvedVersion?: string;
}

/**
 * A person's yes on an update's own card (DOR-5660): who said it, and the
 * version they were updating from. Only server code that saw that yes builds
 * one, and only a real instance plans a carry, so neither a caller that
 * skipped the card nor a request body can stand in for it.
 */
export class PersonCardYes {
  /**
   * Hold one yes.
   *
   * @param approvedBy - The person who said yes.
   * @param fromVersion - The version installed when they said it.
   */
  constructor(
    readonly approvedBy: AuditActor,
    readonly fromVersion?: string
  ) {}
}

/** The update a carry belongs to, for its audit line (DOR-5660). */
export interface CarryContext {
  /** The package updated. */
  packageName: string;
  /** Its display name, when its manifest has one. */
  packageDisplayName?: string;
  /** The version it replaced, when known. */
  fromVersion?: string;
  /** The version it installed. */
  toVersion: string;
  /** The content hash the person approved on the card. */
  contentHash: string;
  /** The person who said yes on the card. */
  approvedBy: AuditActor;
}

/** What {@link UpdateApprovalsPort.land} did. */
export interface LandedCarry {
  /** How many pins moved. */
  moved: number;
  /**
   * Put back each approval the carry replaced, if it still holds what the
   * carry wrote: for an install that rolled back after the move.
   */
  revert(): Promise<void>;
}

/**
 * The extension side of an approved update's carry, wired in by the
 * composition root (`extensions/pin/update-carry.ts`).
 */
export interface UpdateApprovalsPort {
  /**
   * Settles once {@link plan} can read the copies: the extension system's
   * first scan is done, or its bounded wait ended. Absent means at once.
   */
  ready?(): Promise<void>;
  /**
   * Which ids' approvals are pinned to exactly `priorDigest` for a copy in
   * `installRoot`, from the stored approvals.
   */
  plan(
    installRoot: string,
    priorDigest: string,
    ids: readonly string[]
  ): ReadonlyMap<string, PlannedApproval>;
  /**
   * Between the extension scans: run `step` (the move, then the files check),
   * and when it says yes, move each planned pin to `landedDigest`. Rejects
   * only when the move does.
   */
  land(
    planned: ReadonlyMap<string, PlannedApproval>,
    installRoot: string,
    landedDigest: string,
    step: () => Promise<boolean>,
    context: CarryContext
  ): Promise<LandedCarry>;
}

/** The approved package an update installs, as the update card bound it. */
export interface ApprovedPackage {
  /** The staged package, before the npm step. */
  packagePath: string;
  /** The content hash the person approved. */
  contentHash: string;
}

/** What an approved update may carry across, planned before it starts. */
export class ApprovalCarry {
  /**
   * Hold one plan. Built only by {@link planApprovalCarry}.
   *
   * @param installRoot - The plugin folder being updated.
   * @param planned - The approvals the extension side planned.
   * @param kept - Every file and link the old folder held, outside what npm
   *   generates, by root-relative path.
   * @param shipped - Every file of the approved package, by root-relative path.
   * @param context - The update and who approved it, for the audit line.
   */
  constructor(
    readonly installRoot: string,
    readonly planned: ReadonlyMap<string, PlannedApproval>,
    readonly kept: ReadonlyMap<string, string>,
    readonly shipped: ReadonlyMap<string, string>,
    readonly context: CarryContext
  ) {}
}

/** How a file is compared: its bytes and execute bit. */
const fileKey = (sha256: string, executable: boolean) => `file\0${sha256}\0${executable}`;

/** Whether npm generates this root-relative path. */
const npmMade = (rel: string) => OWNED_PATH_CANDIDATES.some((owned) => isAtOrUnder(rel, owned));

/** A folder's digest, or null when it has none. */
async function digestOf(root: string): Promise<string | null> {
  const found = await installFolderDigest(root);
  return found.kind === 'digest' ? found.digest : null;
}

/**
 * Every covered file and link of a folder outside what npm generates, by
 * root-relative path, or null when the folder has no digest.
 */
async function keysOf(root: string): Promise<Map<string, string> | null> {
  const tree = await coveredTreeOf(root);
  if (!tree) return null;
  const keys = new Map<string, string>();
  for (const link of tree.links) if (!npmMade(link.rel)) keys.set(link.rel, `link\0${link.target}`);
  for (const file of tree.files) {
    if (npmMade(file.rel)) continue;
    keys.set(file.rel, fileKey(await fileSha256Hex(file.abs), file.executable));
  }
  return keys;
}

/**
 * The approved package's files, read once and proved to be the approved ones:
 * null when they no longer fold to the approved content hash.
 */
async function shippedFiles(approved: ApprovedPackage): Promise<Map<string, string> | null> {
  const { hash, files } = await packageContentEntries(approved.packagePath);
  if (hash !== approved.contentHash) return null;
  return new Map(files.map((file) => [file.rel, fileKey(file.sha256, file.executable)]));
}

/**
 * The apps whose approval must not move to the new version (DOR-4852), so its
 * code asks in Activity as a first one would: one that gains a server half
 * (an approval of screens alone covers no server code), and one whose data
 * proxy sends a secret to another host or sends another secret (the approved
 * permission set does not record the proxy).
 */
async function mustAskAgain(
  installRoot: string,
  packagePath: string,
  ids: readonly string[]
): Promise<Set<string>> {
  // The installed side needs no integrity check here: the plan carries only
  // an approval pinned to this folder's digest as it is now, so a folder
  // anyone changed carries nothing anyway.
  const [before, after] = await Promise.all([appReachOf(installRoot), appReachOf(packagePath)]);
  const proxyMoved = (id: string) =>
    !!after[id]?.proxy &&
    (after[id]!.proxy!.origin !== before[id]?.proxy?.origin ||
      after[id]!.proxy!.secret !== before[id]?.proxy?.secret);
  // Fail closed: an app whose new manifest DorkOS could not read counts.
  return new Set(
    ids.filter((id) => (after[id]?.hasServer !== false && !before[id]?.hasServer) || proxyMoved(id))
  );
}

/**
 * Plan what an approved update of the plugin at `installRoot` may carry. Call
 * it before anything is removed. An app {@link mustAskAgain} names is never
 * carried.
 *
 * @param installRoot - The plugin folder about to be updated.
 * @param ids - The extension ids the new version carries.
 * @param port - The extension side.
 * @param approved - The staged package and the content hash the person approved.
 * @param context - The update and who approved it on its card.
 * @returns The plan, or undefined when nothing may be carried.
 */
export async function planApprovalCarry(
  installRoot: string,
  ids: readonly string[],
  port: UpdateApprovalsPort,
  approved: ApprovedPackage,
  context: CarryContext
): Promise<ApprovalCarry | undefined> {
  if (ids.length === 0) return undefined;
  const before = await digestOf(installRoot);
  if (!before) return undefined;
  await port.ready?.();
  const gains = await mustAskAgain(installRoot, approved.packagePath, ids).catch(() => null);
  if (!gains) return undefined;
  const planned = port.plan(
    installRoot,
    before,
    ids.filter((id) => !gains.has(id))
  );
  if (planned.size === 0) return undefined;
  const shipped = await shippedFiles(approved).catch(() => null);
  const kept = await keysOf(installRoot);
  // Read while the folder still hashes to the approved pin, before and after.
  if (!shipped || !kept || (await digestOf(installRoot)) !== before) return undefined;
  return new ApprovalCarry(installRoot, planned, kept, shipped, context);
}

/**
 * Whether the landed folder is exactly `landedDigest` and every file in it,
 * outside what npm generates, is one the approved package shipped or one the
 * person kept, byte for byte.
 *
 * @param carry - The plan taken before the update.
 * @param landedDigest - The installer's digest of the staged folder.
 */
export async function landedOnlyWhatWasSeen(
  carry: ApprovalCarry,
  landedDigest: string
): Promise<boolean> {
  if ((await digestOf(carry.installRoot)) !== landedDigest) return false;
  const landed = await keysOf(carry.installRoot);
  if (!landed) return false;
  for (const [rel, key] of landed) {
    if (carry.shipped.get(rel) !== key && carry.kept.get(rel) !== key) return false;
  }
  // The check read the folder at exactly the digest the pin will name.
  return (await digestOf(carry.installRoot)) === landedDigest;
}
