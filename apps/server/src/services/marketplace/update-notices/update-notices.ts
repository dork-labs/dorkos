/**
 * What the background update check tells the person about installed packages
 * (DOR-3069, DOR-3829), and what the app reads back for its Needs-you cards
 * and its Marketplace badge.
 *
 * One check reads every scope, asks the update flow what each installation
 * would update to (no package is downloaded), and keeps the answer in
 * `update-notices.json`. A release a marketplace marks as a security fix is
 * told once per installation and offered version, as a `notable` notice; the
 * rest of what is new is one `quiet` row. `marketplace.updateNotices` says how
 * much of that the person hears: `all`, `security-only`, or `off`.
 *
 * @module services/marketplace/update-notices/update-notices
 */
import { gt as semverGt, valid as semverValid } from 'semver';
import type { Logger } from '@dorkos/shared/logger';
import type { AgentScopeRef } from '../installed-scanner.js';
import { scanUpdateView } from '../flows/update-installed.js';
import { installedVersionOf } from '../flows/update-compare.js';
import type { InstallationUpdateCheck, InstallationUpdatesRequest } from '../flows/update-types.js';
import type { NotificationPayload } from '../../notifications/notification-registry.js';
import { readNotices, writeNotices, type NoticedUpdate, type NoticesFile } from './notices-file.js';

/** How much the person hears, `marketplace.updateNotices`. */
export type UpdateNoticeMode = 'all' | 'security-only' | 'off';

/** The notice kinds a check raises. */
type UpdateNoticeKind = 'marketplace.security_update' | 'marketplace.updates_available';

/**
 * The notices a check may raise, by kind.
 *
 * @internal Exported for testing.
 */
export type RaiseUpdateNotice = <K extends UpdateNoticeKind>(
  kind: K,
  payload: NotificationPayload<K>
) => void;

/** What the check and its readers need. */
export interface UpdateNoticeDeps {
  /** The DorkOS data folder. */
  dorkHome: string;
  /** The registered agents' projects, so their installs are checked too. */
  listAgentScopes?: () => AgentScopeRef[];
  /** The server's one update flow. */
  updateFlow: {
    planInstallations(req: Pick<InstallationUpdatesRequest, 'installations'>): Promise<{
      checks: InstallationUpdateCheck[];
      /** Installations whose marketplace's `dorkos.json` could not be read this time. */
      securityUnread?: ReadonlySet<string>;
    }>;
  };
  /** The person's `marketplace.updateNotices`, read fresh on every call. */
  mode: () => UpdateNoticeMode;
  /** Raise a notice; `notify` from the notification service in production. */
  raise: RaiseUpdateNotice;
  logger: Logger;
  /** The clock; defaults to now. */
  now?: () => Date;
}

/** One security fix on offer, as a Needs-you card shows it. */
interface SecurityUpdateNotice extends NoticedUpdate {
  securityFixes: NonNullable<NoticedUpdate['securityFixes']>;
}

/** A security fix the person skipped, for the Installed row's "Update anyway". */
interface SkippedSecurityNotice extends SecurityUpdateNotice {
  /** The newest fix they skipped. */
  skippedFix: string;
}

/** What the app reads: the cards to stand, and the badge's count. */
export interface UpdateNoticesView {
  mode: UpdateNoticeMode;
  /** When the last background check finished; absent before the first. */
  checkedAt?: string;
  /** Security fixes on offer that the person has not installed or skipped. */
  security: SecurityUpdateNotice[];
  /** Security fixes on offer that the person chose to skip. */
  skipped: SkippedSecurityNotice[];
  /**
   * Packages (not installations) with an update the person hears about:
   * every one under `all`, only those with a security fix still owed a card
   * under `security-only`, none under `off`. The Marketplace badge.
   */
  behindCount: number;
}

/** Each call waits for the one before, so a check and a skip never write over each other. */
let queue: Promise<unknown> = Promise.resolve();

/** Run `task` after every earlier read-modify-write of the record. */
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** The newest security release an update reaches. */
function newestFix(update: NoticedUpdate): string | undefined {
  return update.securityFixes?.at(-1)?.version;
}

/**
 * Whether the person still owes a security update a card: it is a security
 * update, and they have not skipped its newest fix or one after it.
 */
function securityStillOwed(update: NoticedUpdate, skipped: NoticesFile['skipped']): boolean {
  const newest = newestFix(update);
  if (!newest) return false;
  const skip = skipped[update.installPath];
  if (!skip) return true;
  return semverValid(newest) && semverValid(skip) ? semverGt(newest, skip) : newest !== skip;
}

/** The record's shape for one offered check. */
function noticed(check: InstallationUpdateCheck): NoticedUpdate {
  return {
    installPath: check.installPath,
    packageName: check.packageName,
    marketplace: check.marketplace,
    installedVersion: check.installedVersion,
    latestVersion: check.latestVersion,
    scope: check.scope,
    ...(check.agentPath !== undefined && { agentPath: check.agentPath }),
    ...(check.agentName !== undefined && { agentName: check.agentName }),
    ...(check.securityFixes && { securityFixes: check.securityFixes }),
  };
}

/** The part of a notice that names a package. */
function named(update: NoticedUpdate) {
  return { name: update.packageName, from: update.installedVersion, to: update.latestVersion };
}

/**
 * Run one background check and tell the person what is new. Does nothing,
 * and reaches no marketplace, when `marketplace.updateNotices` is `off`.
 *
 * @param deps - The data folder, update flow, setting and notice sink.
 * @returns The record as written, or `undefined` when the setting is off.
 */
export async function runUpdateNoticeCheck(
  deps: UpdateNoticeDeps
): Promise<NoticesFile | undefined> {
  const mode = deps.mode();
  if (mode === 'off') return undefined;
  // The slow part, reaching every marketplace, runs outside the record's
  // queue, so a person's skip never waits on it.
  const records = await scanUpdateView(deps, undefined);
  const { checks, securityUnread } = await deps.updateFlow.planInstallations({
    installations: records,
  });
  const answered = checks.filter((c) => c.status === 'update-available').map(noticed);
  const unanswered = new Set(
    checks.filter((c) => c.status === 'unknown').map((c) => c.installPath)
  );
  const installed = new Set(records.map((r) => r.package.installPath));

  return serialized(async () => {
    // The person may have turned notices off while the marketplaces answered.
    if (deps.mode() === 'off') return undefined;
    const previous = await readNotices(deps.dorkHome);
    // A check that couldn't answer this time keeps what the last one said, so
    // a failed check never hides a security fix until the next good one. So
    // does a check whose marketplace's dorkos.json couldn't be read.
    const updates = [
      ...answered.map((u) => keptFixes(u, previous.updates, securityUnread)),
      ...previous.updates.filter((u) => unanswered.has(u.installPath)),
    ];
    // Forget what was said about an installation that is gone, so a fresh
    // install of the same package is told about afresh.
    const notified = pick(previous.notified, installed);
    const notifiedSecurity = pick(previous.notifiedSecurity, installed);
    const skipped = pick(previous.skipped, installed);

    const security = updates.filter(
      (u) => securityStillOwed(u, skipped) && notifiedSecurity[u.installPath] !== newestFix(u)
    );
    // Every version not yet told joins the quiet row, a security fix's too:
    // the row is the history of what is new, the card is what waits (DOR-3829).
    const behind =
      mode === 'all' ? updates.filter((u) => notified[u.installPath] !== u.latestVersion) : [];

    for (const update of security) {
      deps.raise('marketplace.security_update', {
        ...named(update),
        installPath: update.installPath,
        fix: newestFix(update)!,
      });
      notifiedSecurity[update.installPath] = newestFix(update)!;
      notified[update.installPath] = update.latestVersion;
    }
    if (behind.length > 0) {
      // One line per package and version: a package installed in two places
      // is one update to the person, as the badge counts it.
      const packages = [
        ...new Map(behind.map((u) => [`${u.packageName}\n${u.latestVersion}`, named(u)])).values(),
      ];
      deps.raise('marketplace.updates_available', { packages });
    }
    for (const update of behind) notified[update.installPath] = update.latestVersion;

    const next: NoticesFile = {
      version: 1,
      checkedAt: (deps.now?.() ?? new Date()).toISOString(),
      updates,
      notified,
      notifiedSecurity,
      skipped,
    };
    await writeNotices(deps.dorkHome, next);
    return next;
  });
}

/**
 * An offered update whose marketplace's `dorkos.json` couldn't be read keeps
 * the security fixes the last check found for the same installation, at the
 * same installed and offered versions (DOR-3069). Any other change, or a
 * sidecar read again, answers afresh, so a withdrawn mark still drops.
 */
function keptFixes(
  update: NoticedUpdate,
  previous: readonly NoticedUpdate[],
  unread: ReadonlySet<string> | undefined
): NoticedUpdate {
  if (update.securityFixes || !unread?.has(update.installPath)) return update;
  const before = previous.find(
    (p) =>
      p.installPath === update.installPath &&
      p.installedVersion === update.installedVersion &&
      p.latestVersion === update.latestVersion
  );
  return before?.securityFixes ? { ...update, securityFixes: before.securityFixes } : update;
}

/** The entries of `record` whose installation is still installed. */
function pick(record: Record<string, string>, installed: Set<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => installed.has(key)));
}

/**
 * What the app shows now: the last check's offered updates, less any
 * installation updated or removed since (read from disk, no marketplace
 * reached), filtered by the person's setting.
 *
 * @param deps - The data folder, agent scopes and setting.
 */
export async function readUpdateNotices(
  deps: Pick<UpdateNoticeDeps, 'dorkHome' | 'listAgentScopes' | 'mode'>
): Promise<UpdateNoticesView> {
  const mode = deps.mode();
  const notices = await readNotices(deps.dorkHome);
  const view = { mode, ...(notices.checkedAt && { checkedAt: notices.checkedAt }) };
  if (mode === 'off' || notices.updates.length === 0) {
    return { ...view, security: [], skipped: [], behindCount: 0 };
  }
  const records = await scanUpdateView(deps, undefined);
  const nowInstalled = new Map(
    records.map((r) => [r.package.installPath, installedVersionOf(r)?.version])
  );
  const standing = notices.updates.filter(
    (u) => nowInstalled.get(u.installPath) === u.installedVersion
  );
  const security = standing.filter((u): u is SecurityUpdateNotice =>
    securityStillOwed(u, notices.skipped)
  );
  const skippedFixes = standing.flatMap((u): SkippedSecurityNotice[] => {
    const skippedFix = notices.skipped[u.installPath];
    return u.securityFixes && skippedFix && !securityStillOwed(u, notices.skipped)
      ? [{ ...u, securityFixes: u.securityFixes, skippedFix }]
      : [];
  });
  const counted = mode === 'all' ? standing : security;
  const behindCount = new Set(counted.map((u) => u.packageName)).size;
  return { ...view, security, skipped: skippedFixes, behindCount };
}

/** Why a skip was refused. */
export type SkipRefusal = 'not-offered';

/**
 * The person chose not to install a security fix: stop showing its card until
 * a newer security release is on offer. Refused unless the last check offered
 * exactly that version to that installation, so a stale card can't skip
 * something newer than what the person saw.
 *
 * @param deps - The data folder.
 * @param installPath - The installation.
 * @param version - The offered version the card showed.
 */
export function skipSecurityUpdate(
  deps: Pick<UpdateNoticeDeps, 'dorkHome'>,
  installPath: string,
  version: string
): Promise<{ skipped: true } | { refused: SkipRefusal }> {
  return serialized(async () => {
    const notices = await readNotices(deps.dorkHome);
    const update = notices.updates.find(
      (u) => u.installPath === installPath && u.latestVersion === version
    );
    const newest = update && newestFix(update);
    if (!newest) return { refused: 'not-offered' as const };
    await writeNotices(deps.dorkHome, {
      ...notices,
      skipped: { ...notices.skipped, [installPath]: newest },
    });
    return { skipped: true as const };
  });
}
