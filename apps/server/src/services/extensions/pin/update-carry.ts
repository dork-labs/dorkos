/**
 * One plugin update asks once, not twice (DOR-4987): the approval half. A
 * person who approves an update approves its exact files: the card binds the
 * new version's content hash, and the installer refuses any other files
 * (`install-dispatch.ts`). Before this, a mini app the plugin carries still
 * paused afterwards and asked again in Activity, because its approval is
 * pinned to the digest of the whole plugin folder (DOR-3068) and every update
 * changes that digest. Here the update's yes moves that pin to the files the
 * update put there.
 *
 * The plugin install flow owns the files half (`marketplace/flows/approval-carry.ts`):
 * the folder's digest before the update, what the person kept in it, and the
 * check that the landed folder holds nothing nobody saw. This module decides,
 * from the stored approvals alone, which ids may be carried, and writes the
 * move. The composition root wires the two together through
 * {@link UpdateApprovalsPort}, so neither domain imports the other.
 *
 * A pin moves only when every one of these holds, and stays otherwise, which
 * leaves the normal "changed since you approved it" row:
 *
 * - **A live approval.** The id is approved to run, its approval is pinned by
 *   digest (never a dev link or path trust), and that digest is the plugin
 *   folder's when the update starts. A copy already waiting on changed files
 *   keeps waiting: the update must not stand for an edit nobody saw.
 * - **This copy, or one it provably shares.** The approval names this copy,
 *   or another copy of the same trusted origin this one shares
 *   (`sharesApprovedOrigin`). The second moves the approval here, as an
 *   uninstall hands it to an heir; only one copy of an id runs at a time.
 * - **Unchanged since the plan.** The stored approval is exactly what it was
 *   when planned, so a withdrawal or another yes in between wins.
 *
 * What it never touches: the permission set (`approvedPermissions`) and the
 * places a person allowed. A new version that asks to reach more, or declares
 * new places, still waits for a person through the same approval queue. A
 * person's own yes (`personApprovedDigest`, DOR-3547) moves with the pin only
 * when it named exactly the old pin, as `places-only-update.ts` does.
 *
 * @module services/extensions/pin/update-carry
 */
import path from 'path';
import { isDeepStrictEqual } from 'node:util';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovedSource } from '@dorkos/shared/config-schema';
import type {
  PlannedApproval,
  UpdateApprovalsPort,
} from '../../marketplace/flows/approval-carry.js';
import { sharesApprovedOrigin, type ExtensionApprovals } from '../extension-load-policy.js';
import { isPathWithin } from './approval-heir.js';
import { writePinMoves } from './pin-moves.js';
import { logger } from '../../../lib/logger.js';

/** The fixed audit line a pin moved by an approved update leaves. */
export const PIN_MOVED_BY_UPDATE_SUMMARY = 'pin moved by an approved update';

/**
 * Which ids an approved update of the plugin at `installRoot` may carry: each
 * approved id pinned to exactly `priorDigest`, for this copy or one that
 * provably shares its approved origin. Pure.
 *
 * @param input.installRoot - The plugin folder about to be updated.
 * @param input.priorDigest - Its digest now, before anything is removed.
 * @param input.ids - The extension ids the new version carries.
 * @param input.approvals - `config.extensions`.
 * @param input.copies - Every copy the last scan found, shadowed ones too.
 * @returns Each carried id's approval as it stands, and its copy's folder.
 */
export function plannedApprovals(input: {
  installRoot: string;
  priorDigest: string;
  ids: readonly string[];
  approvals: ExtensionApprovals;
  copies: readonly ExtensionRecord[];
}): Map<string, PlannedApproval> {
  const { installRoot, approvals } = input;
  const plugin = path.basename(installRoot);
  const planned = new Map<string, PlannedApproval>();
  for (const id of input.ids) {
    if (!approvals.approvedToRun.includes(id)) continue;
    const source = approvals.approvedSources?.[id];
    if (!source?.digest || source.devLink || source.digest !== input.priorDigest) continue;
    if (isPathWithin(source.path, installRoot) && source.plugin === plugin) {
      planned.set(id, { source, copyPath: path.resolve(source.path) });
      continue;
    }
    const sibling = input.copies.find(
      (copy) =>
        copy.id === id &&
        copy.sourcePlugin === plugin &&
        isPathWithin(copy.path, installRoot) &&
        sharesApprovedOrigin(copy, approvals)
    );
    if (sibling) planned.set(id, { source, copyPath: path.resolve(sibling.path) });
  }
  return planned;
}

/**
 * The approvals to store once an approved update landed exactly `landedDigest`
 * and the files half found nothing nobody saw. Pure.
 *
 * @param planned - From {@link plannedApprovals}.
 * @param installRoot - The plugin folder.
 * @param landedDigest - The installer's digest of the files it landed.
 * @param approvals - `config.extensions` now.
 * @returns The moved approvals by id; an id whose approval changed since the
 *   plan is left out.
 */
export function carriedSources(
  planned: ReadonlyMap<string, PlannedApproval>,
  installRoot: string,
  landedDigest: string,
  approvals: ExtensionApprovals
): Record<string, ExtensionApprovedSource> {
  const plugin = path.basename(installRoot);
  const sources: Record<string, ExtensionApprovedSource> = {};
  for (const [id, { source, copyPath }] of planned) {
    if (!source.digest || !approvals.approvedToRun.includes(id)) continue;
    if (!isDeepStrictEqual(approvals.approvedSources?.[id], source)) continue;
    const { personApprovedDigest, ...rest } = source;
    sources[id] = {
      ...rest,
      path: copyPath,
      plugin,
      digest: landedDigest,
      // A person's own yes stands for the new files only when it named the
      // old pin exactly; their OK on the update card is to these files.
      ...(personApprovedDigest === source.digest ? { personApprovedDigest: landedDigest } : {}),
    };
  }
  return sources;
}

/**
 * Move each planned pin to the files an approved update landed, in one
 * config write with one audit line per moved pin
 * ({@link PIN_MOVED_BY_UPDATE_SUMMARY}). Call it between the extension
 * manager's scans, straight after the move.
 *
 * @returns How many pins moved.
 */
function keepApprovals(
  planned: ReadonlyMap<string, PlannedApproval>,
  installRoot: string,
  landedDigest: string
): number {
  let moved: Record<string, ExtensionApprovedSource> = {};
  writePinMoves({
    next: (before) => {
      moved = carriedSources(planned, installRoot, landedDigest, before);
      if (Object.keys(moved).length === 0) return null;
      return { ...before, approvedSources: { ...(before.approvedSources ?? {}), ...moved } };
    },
    subsystem: 'keeping an app approved through an update a person approved',
    action: 'extension.pin_moved_by_update',
    summary: PIN_MOVED_BY_UPDATE_SUMMARY,
    audits: () =>
      Object.keys(moved).map((id) => ({
        id,
        change: [{ field: 'digest', before: planned.get(id)?.source.digest, after: landedDigest }],
      })),
  });
  return Object.keys(moved).length;
}

/**
 * The approval half of {@link UpdateApprovalsPort}: plans from the copies the
 * extension manager's last scan found, and lands between its scans, so no
 * scan sees the new files before their pin.
 *
 * @param manager - The extension manager.
 * @param approvals - Reads `config.extensions`.
 */
export function createUpdateApprovals(
  manager: {
    listCopies(): ExtensionRecord[];
    betweenScans<T>(job: () => Promise<T>): Promise<T>;
  },
  approvals: () => ExtensionApprovals
): UpdateApprovalsPort {
  return {
    plan: (installRoot, priorDigest, ids) =>
      plannedApprovals({
        installRoot,
        priorDigest,
        ids,
        approvals: approvals(),
        copies: manager.listCopies(),
      }),
    land: (planned, installRoot, landedDigest, step) =>
      manager.betweenScans(async () => {
        // A failed move rejects; the files half refusing moves no pin.
        if (!(await step())) return 0;
        try {
          return keepApprovals(planned, installRoot, landedDigest);
        } catch (err) {
          // The update landed either way; its mini apps ask as they did before.
          logger.warn('[Extensions] Could not keep an app approved through its update', err);
          return 0;
        }
      }),
  };
}
