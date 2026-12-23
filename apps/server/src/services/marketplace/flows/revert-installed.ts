/**
 * Undo an installation's last approved update (DOR-4852, Security's DOR-4856
 * point 7): one card, the same card an update raises, then a reinstall of the
 * earlier version's kept files held to exactly what the card bound.
 *
 * An agent may ask; only a person's yes on the card runs it. There is no undo
 * of an undo: once it lands, the way forward is a normal update card.
 *
 * @module services/marketplace/flows/revert-installed
 */
import type { InstallerLike } from '../installer/marketplace-installer.js';
import { disclosedEffectsOf } from '../preview/disclosed-effects.js';
import type { InstallResult } from '../types.js';
import { recordPackageChange } from '../lib/record-package-change.js';
import { RevertRefusedError } from '../previous/revert-checks.js';
import { PackageNotInstalledError } from './uninstall/support.js';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { PersonCardYes } from './approval-carry.js';
import {
  callerSpelling,
  scanUpdateView,
  type ApprovableUpdate,
  type ApprovalGate,
  type InstalledUpdatesDeps,
  type RequestedProject,
} from './update-installed.js';

/** What an undo needs beyond the update dependencies. */
export interface RevertDeps extends InstalledUpdatesDeps {
  installer: Pick<InstallerLike, 'previewRevert' | 'revert'>;
}

/**
 * Ask a person about undoing one installation's last approved update, and on
 * a yes put the earlier version back.
 *
 * @param deps - The update dependencies and the installer.
 * @param req - The project and the one installation to undo; `name`, when
 *   given, must be the package installed there; `approvedBy`, who said yes.
 * @param gate - The surface's way of asking a person.
 * @param settle - Called with the undo once it landed (consent is recorded here).
 * @returns The refusal, or what the reinstall answered.
 * @throws {RevertRefusedError} When there is nothing to undo, or the kept
 *   version is not the one the card showed.
 */
export async function applyApprovedRevert<R>(
  deps: RevertDeps,
  req: RequestedProject & {
    installPath: string;
    name?: string;
    /** Read once the gate let the undo run: who said yes on its card, if anyone (DOR-5660). */
    approvedBy?: () => AuditActor | undefined;
  },
  gate: ApprovalGate<R>,
  settle?: (landed: ApprovableUpdate[]) => Promise<void>
): Promise<{ refused: R } | { result: InstallResult }> {
  const record = (await scanUpdateView(deps, req.projectPath)).find(
    (r) => r.package.installPath === req.installPath
  );
  if (!record || (req.name !== undefined && record.package.name !== req.name)) {
    throw new PackageNotInstalledError(req.name ?? req.installPath);
  }
  const pkg = record.package;
  // As an update never reinstalls one: it would replace the link, and the
  // person's working copy behind it.
  if (record.linked || pkg.devLink) {
    const reason = 'it runs from a linked folder, which DorkOS never replaces';
    recordPackageChange({
      kind: 'revert_refused',
      name: pkg.name,
      ...(pkg.agentPath !== undefined && { projectPath: pkg.agentPath }),
      reason,
    });
    throw new RevertRefusedError(pkg.name, reason);
  }
  const target = {
    name: pkg.name,
    ...(pkg.agentPath !== undefined && { projectPath: pkg.agentPath }),
    installRoot: pkg.installPath,
  };
  const plan = await deps.installer.previewRevert(target);
  const projectPath = callerSpelling(pkg.agentPath, req);
  const disclosed = disclosedEffectsOf(plan.preview);
  const update: ApprovableUpdate = {
    packageName: pkg.name,
    installPath: pkg.installPath,
    type: pkg.type,
    scope: pkg.scope ?? 'global',
    ...(projectPath !== undefined && { projectPath }),
    ...(pkg.agentName !== undefined && { agentName: pkg.agentName }),
    installedVersion: pkg.version,
    latestVersion: plan.version,
    disclosed,
    contentHash: plan.contentHash,
    extensions: plan.preview.extensions,
    npmDependencies: plan.preview.npmDependencies,
    revert: true,
  };

  const refused = await gate([update]);
  if (refused !== undefined) return { refused };

  // As an update: only a person's yes on the card keeps the mini apps approved.
  const approvedBy = req.approvedBy?.();
  const result = await deps.installer.revert({
    ...target,
    approvedContentHash: plan.contentHash,
    approvedDisclosure: disclosed,
    ...(approvedBy && { cardYes: new PersonCardYes(approvedBy, pkg.version) }),
  });
  if (result.ok) {
    await settle?.([update]);
    deps.onPluginsChanged({
      projectPath,
      packageName: result.packageName,
      action: 'install',
    });
  }
  return { result };
}
