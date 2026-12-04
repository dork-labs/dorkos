/**
 * One plugin update asks once, not twice (DOR-4987): the files half. An
 * approved update may move a mini app's approval to the files it lands
 * (`extensions/pin/update-carry.ts` decides which, and writes it). This half
 * proves those files are what the person approved and nothing else:
 *
 * - **Planned on the old files.** Before the update's uninstall half, the
 *   plugin folder's digest is read, and every file and link the person keeps
 *   there (outside paths the installer generates, like npm's `node_modules`)
 *   is hashed, while the folder still hashes the same before and after.
 * - **Only an approved update plans.** `installer/update.ts` plans only for a
 *   request held to the content hash the person approved on the update card,
 *   and the plan is an {@link ApprovalCarry} instance, so no request body can
 *   stand in for one.
 * - **Nothing unseen landed.** After the move, the folder must hash to the
 *   digest the installer took of the staged copy, and every file in it must be
 *   one the new install record lists with those bytes, inside an
 *   installer-generated path, or byte-identical to what the person kept.
 *   A carried-over file edited after the plan, or a new one nobody saw, fails
 *   it, and the mini app asks in Activity as before.
 *
 * Move and check run between the extension manager's scans
 * ({@link UpdateApprovalsPort.land}), so no scan sees the new files first.
 *
 * @module services/marketplace/flows/approval-carry
 */
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';
import { coveredTreeOf, installFolderDigest } from '../lib/install-digest.js';
import { readInstalledFiles } from '../lib/records/installed-files.js';
import { fileSha256Hex, isAtOrUnder } from '../lib/records/tree-scan.js';

/** One approval an update may carry, as planned. */
export interface PlannedApproval {
  /** The stored approval, exactly as it stood when planned. */
  source: ExtensionApprovedSource;
  /** The folder of the copy in the updated plugin. */
  copyPath: string;
}

/**
 * The extension side of an approved update's carry, wired in by the
 * composition root (`extensions/pin/update-carry.ts`).
 */
export interface UpdateApprovalsPort {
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
   *
   * @returns How many pins moved.
   */
  land(
    planned: ReadonlyMap<string, PlannedApproval>,
    installRoot: string,
    landedDigest: string,
    step: () => Promise<boolean>
  ): Promise<number>;
}

/** What an approved update may carry across, planned before it starts. */
export class ApprovalCarry {
  /**
   * Hold one plan. Built only by {@link planApprovalCarry}.
   *
   * @param installRoot - The plugin folder being updated.
   * @param planned - The approvals the extension side planned.
   * @param kept - Every file and link the old folder held outside
   *   installer-generated paths, by root-relative path.
   */
  constructor(
    readonly installRoot: string,
    readonly planned: ReadonlyMap<string, PlannedApproval>,
    readonly kept: ReadonlyMap<string, string>
  ) {}
}

/** A folder's digest, or null when it has none. */
async function digestOf(root: string): Promise<string | null> {
  const found = await installFolderDigest(root);
  return found.kind === 'digest' ? found.digest : null;
}

/**
 * Every covered file (bytes and executable bit) and link (its text) of a
 * folder outside `ownedPaths`, by root-relative path, or null when the folder
 * has no digest.
 */
async function keysOf(
  root: string,
  ownedPaths: readonly string[]
): Promise<Map<string, string> | null> {
  const tree = await coveredTreeOf(root);
  if (!tree) return null;
  const owned = (rel: string) => ownedPaths.some((prefix) => isAtOrUnder(rel, prefix));
  const keys = new Map<string, string>();
  for (const link of tree.links) if (!owned(link.rel)) keys.set(link.rel, `link\0${link.target}`);
  for (const file of tree.files) {
    if (owned(file.rel)) continue;
    keys.set(file.rel, `file\0${await fileSha256Hex(file.abs)}\0${file.executable}`);
  }
  return keys;
}

/**
 * Plan what an approved update of the plugin at `installRoot` may carry. Call
 * it before anything is removed.
 *
 * @param installRoot - The plugin folder about to be updated.
 * @param ids - The extension ids the new version carries.
 * @param port - The extension side.
 * @returns The plan, or undefined when nothing may be carried.
 */
export async function planApprovalCarry(
  installRoot: string,
  ids: readonly string[],
  port: UpdateApprovalsPort
): Promise<ApprovalCarry | undefined> {
  if (ids.length === 0) return undefined;
  const before = await digestOf(installRoot);
  if (!before) return undefined;
  const planned = port.plan(installRoot, before, ids);
  if (planned.size === 0) return undefined;
  const record = await readInstalledFiles(installRoot);
  if (!record) return undefined;
  const kept = await keysOf(installRoot, record.ownedPaths);
  // Read while the folder still hashes to the approved digest, before and after.
  if (!kept || (await digestOf(installRoot)) !== before) return undefined;
  return new ApprovalCarry(installRoot, planned, kept);
}

/**
 * Whether the landed folder is exactly `landedDigest` and holds only the new
 * install's own files, installer-generated ones, and files the person kept
 * unchanged since the plan.
 *
 * @param carry - The plan taken before the update.
 * @param landedDigest - The installer's digest of the staged folder.
 */
export async function landedOnlyWhatWasSeen(
  carry: ApprovalCarry,
  landedDigest: string
): Promise<boolean> {
  if ((await digestOf(carry.installRoot)) !== landedDigest) return false;
  const record = await readInstalledFiles(carry.installRoot);
  if (!record) return false;
  const landed = await keysOf(carry.installRoot, record.ownedPaths);
  if (!landed) return false;
  for (const [rel, key] of landed) {
    const recorded = record.files[rel];
    if (recorded && key.startsWith(`file\0${recorded.slice('sha256:'.length)}\0`)) continue;
    if (carry.kept.get(rel) !== key) return false;
  }
  // The check read the folder at exactly the digest the pin will name.
  return (await digestOf(carry.installRoot)) === landedDigest;
}
