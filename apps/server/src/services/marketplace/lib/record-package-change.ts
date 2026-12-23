/**
 * Package installs, updates and removals in the audit log (spec `audit-trail`
 * PR2).
 *
 * Recorded where the change commits, not at each door, so the app, the HTTP
 * routes and the MCP tools are covered by one call each. An update removes the
 * old version and installs the new one; it is recorded once, as an update, and
 * the removal half (`replacing: true`) records nothing. An update that fails
 * is recorded too, and says whether the package was left in place or is now
 * gone: the removal half can succeed and the install half fail, and that must
 * not happen without a trace. Who acted comes from the current audit scope.
 *
 * An update card's life is recorded here too (DOR-4852, Security's ruling on
 * DOR-4856): staged, shown, approved or declined, each with the content hash
 * the card binds, and the update row carries the hash that landed, so any row
 * can be matched to the exact files a person saw.
 *
 * @module services/marketplace/lib/record-package-change
 */
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { personWhoDecided, recordAudit } from '../../record/audit/audit-trail.js';

/** Who said yes on an update card, for the surface that saw it (DOR-5660). */
export { personWhoDecided };
import type { ApprovableUpdate } from '../flows/update-installed.js';

/** What a package's sidecar said, either side of a change. */
export interface PackageVersionFacts {
  /** The version installed. */
  version?: string;
  /** The commit it was installed from, when it came from git. */
  commitSha?: string;
  /** The content hash of the files that landed, which an approval card binds (DOR-4852). */
  contentHash?: string;
}

/** What happened to a package. */
export type PackageChange =
  | {
      /** `reverted`: an undo put back the version an approved update replaced (DOR-4852). */
      kind: 'installed' | 'updated' | 'reverted';
      name: string;
      source?: string;
      projectPath?: string;
      before?: PackageVersionFacts | null;
      after: PackageVersionFacts;
    }
  | { kind: 'uninstalled'; name: string; purge: boolean; projectPath?: string }
  | {
      kind: 'update_failed';
      name: string;
      projectPath?: string;
      before: PackageVersionFacts | null;
      /** Whether the package is gone now (the removal half ran, the install did not). */
      removed: boolean;
      error: string;
    }
  | {
      /** An undo DorkOS refused before changing anything (DOR-4852). */
      kind: 'revert_refused';
      name: string;
      projectPath?: string;
      /** The hash the undo's card bound, when it had one. */
      contentHash?: string;
      reason: string;
    };

/** A short commit id: a full one is long hex, which redaction hides. */
const short = (sha?: string) => (sha ? sha.slice(0, 12) : undefined);

/**
 * A content hash short enough to survive the log's sweep of long hex (32 or
 * more digits), and long enough (96 bits) to match one card's files.
 *
 * @param hash - `sha256:<hex>`.
 */
const auditHash = (hash?: string) => (hash ? hash.slice(0, 'sha256:'.length + 24) : undefined);

/** Before/after rows for the facts that changed or are known. */
function versionChanges(
  before: PackageVersionFacts | null | undefined,
  after: PackageVersionFacts
): AuditChange[] {
  const change: AuditChange[] = [];
  if (after.version !== undefined || before?.version !== undefined) {
    change.push({
      field: 'version',
      ...(before?.version !== undefined ? { before: before.version } : {}),
      ...(after.version !== undefined ? { after: after.version } : {}),
    });
  }
  if (after.commitSha !== undefined || before?.commitSha !== undefined) {
    change.push({
      field: 'commit',
      ...(before?.commitSha !== undefined ? { before: short(before.commitSha) } : {}),
      ...(after.commitSha !== undefined ? { after: short(after.commitSha) } : {}),
    });
  }
  if (after.contentHash !== undefined || before?.contentHash !== undefined) {
    change.push({
      field: 'contentHash',
      ...(before?.contentHash !== undefined ? { before: auditHash(before.contentHash) } : {}),
      ...(after.contentHash !== undefined ? { after: auditHash(after.contentHash) } : {}),
    });
  }
  return change;
}

/**
 * Record one package change.
 *
 * @param change - What happened.
 */
export function recordPackageChange(change: PackageChange): void {
  const where = change.projectPath ? ` in ${change.projectPath}` : '';
  const target = {
    type: 'package',
    id: change.name,
    name: change.name,
    ...(change.projectPath ? { containerId: change.projectPath } : {}),
  };
  if (change.kind === 'uninstalled') {
    recordAudit({
      action: 'marketplace.uninstalled',
      operation: 'remove',
      target,
      outcome: 'ok',
      summary: `Removed ${change.name}${change.purge ? ' and its data' : ''}${where}`,
    });
    return;
  }
  if (change.kind === 'update_failed') {
    recordAudit({
      action: 'marketplace.update_failed',
      operation: change.removed ? 'remove' : 'modify',
      target,
      outcome: 'failed',
      error: change.error,
      ...(change.before ? { change: versionChanges(change.before, {}) } : {}),
      summary: change.removed
        ? `Tried to update ${change.name}${where}; the old version was removed and the new one did not install`
        : `Tried to update ${change.name}${where}; nothing changed`,
    });
    return;
  }
  if (change.kind === 'revert_refused') {
    recordAudit({
      action: 'marketplace.revert_refused',
      operation: 'modify',
      target,
      outcome: 'refused',
      error: change.reason,
      ...(change.contentHash
        ? { change: [{ field: 'contentHash', after: auditHash(change.contentHash) }] }
        : {}),
      summary: `Refused to undo the update of ${change.name}${where}; nothing changed`,
    });
    return;
  }
  const change_ = versionChanges(change.before, change.after);
  if (change.source) change_.push({ field: 'source', after: change.source });
  recordAudit({
    action: `marketplace.${change.kind}`,
    operation: change.kind === 'installed' ? 'create' : 'modify',
    target,
    outcome: 'ok',
    ...(change_.length ? { change: change_ } : {}),
    summary: `${{ installed: 'Installed', updated: 'Updated', reverted: 'Undid the update of' }[change.kind]} ${change.name}${
      change.after.version
        ? `${change.kind === 'reverted' ? ', back to' : ''} ${change.after.version}`
        : ''
    }${where}`,
  });
}

/** One step of an update card's life. */
export type UpdateCardStep = 'staged' | 'shown' | 'approved' | 'declined' | 'refused';

/** What each step says, after the package's name. */
const SAID: Record<UpdateCardStep, string> = {
  staged: 'was staged for a person to approve',
  shown: 'was shown on an update card',
  approved: 'was approved on its update card',
  declined: 'was declined on its update card',
  refused: 'was refused by DorkOS before anyone decided',
};

/**
 * Record one step for every update on a card.
 *
 * @param step - What happened.
 * @param updates - The updates the card is for.
 * @param facts - Whether the asking turn read outside words, and the card's id once shown.
 */
export function recordUpdateCardStep(
  step: UpdateCardStep,
  updates: readonly ApprovableUpdate[],
  facts: { outsideWords?: boolean; approvalId?: string; reason?: string } = {}
): void {
  for (const update of updates) {
    const where = update.projectPath ? ` in ${update.projectPath}` : '';
    const change: AuditChange[] = [
      { field: 'version', before: update.installedVersion, after: update.latestVersion },
      { field: 'contentHash', after: auditHash(update.contentHash) },
      ...(facts.approvalId ? [{ field: 'approval', after: facts.approvalId }] : []),
      ...(facts.outsideWords ? [{ field: 'askedFrom', after: 'a turn with outside words' }] : []),
      ...(facts.reason ? [{ field: 'reason', after: facts.reason }] : []),
    ];
    recordAudit({
      action: `marketplace.update_${step}`,
      operation: 'modify',
      target: {
        type: 'package',
        id: update.packageName,
        name: update.packageName,
        ...(update.projectPath ? { containerId: update.projectPath } : {}),
      },
      outcome: step === 'declined' || step === 'refused' ? 'refused' : 'ok',
      change,
      summary: `${update.packageName} ${update.latestVersion}${where} ${SAID[step]}`,
    });
  }
}
