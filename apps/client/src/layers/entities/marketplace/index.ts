/**
 * Marketplace entity — domain hooks for package install, uninstall, update checks,
 * source management, and browse/discovery queries.
 *
 * @module entities/marketplace
 */

// --- Query key factory ---
export { marketplaceKeys } from './api/query-keys';

// --- Lib ---
// The one sentence that describes a package's scheduled job, shared by every
// surface that has to disclose one before a person says yes.
export { describePreviewSchedule, runsUnattended } from './lib/describe-schedule';

// --- Query hooks ---
export { useMarketplacePackages } from './model/use-marketplace-packages';
export { useMarketplacePackage } from './model/use-marketplace-package';
export { usePermissionPreview } from './model/use-permission-preview';
export { PreviewRefusedNotice, isPreviewRefusal } from './ui/PreviewRefusedNotice';
export { useInstalledPackages } from './model/use-installed-packages';
export { usePackageInstallations } from './model/use-package-installations';
export { useInstalledIntegrity } from './model/use-installed-integrity';
export { useInstalledUpdates, UPDATE_CHECK_STALE_MS } from './model/use-installed-updates';
export type { UseInstalledUpdatesOptions } from './model/use-installed-updates';
export { useMarketplaceSources } from './model/use-marketplace-sources';

// --- Mutation hooks ---
export { useInstallPackage } from './model/use-install-package';
export type { InstallPackageArgs } from './model/use-install-package';

export { useUninstallPackage } from './model/use-uninstall-package';
export type { UninstallPackageArgs } from './model/use-uninstall-package';

export { useCheckPackageFiles } from './model/use-check-package-files';
export type { CheckPackageFilesArgs } from './model/use-check-package-files';

export {
  settleAppliedCheck,
  useApplyUpdates,
  useApplyingInstallPaths,
} from './model/use-apply-updates';

export { useReviewHeldBackPackage } from './model/use-review-held-back';
export { useHeldBackPackages } from './model/use-held-back-packages';
export {
  useUpdateNotices,
  useSkipSecurityUpdate,
  UPDATE_NOTICES_STALE_MS,
} from './model/use-update-notices';
export type { SkipSecurityUpdateArgs } from './model/use-update-notices';
export { cutOnWord, securityFixSummary, SECURITY_SUMMARY_SHOWN_MAX } from './lib/security-fix-copy';

export { useKeepPackageFiles } from './model/use-keep-package-files';
export type { KeepPackageFilesArgs } from './model/use-keep-package-files';

// --- Dev links (DOR-2696) ---
export { useDevLinks } from './model/use-dev-links';
export { usePreviewDevLink, useLinkFolder, useUnlinkDevLink } from './model/use-dev-link-mutations';
export type { UnlinkDevLinkArgs } from './model/use-dev-link-mutations';
export { useDevLinkReloadSync } from './model/use-dev-link-reload-sync';
export { useDevLinkReloadStore, devLinkKey } from './model/dev-link-reload-store';

export { useAddMarketplaceSource } from './model/use-add-marketplace-source';

export { useRemoveMarketplaceSource } from './model/use-remove-marketplace-source';

export { useRefreshMarketplaceSource } from './model/use-refresh-marketplace-source';

// No UI. `SkillPacksList` drew the profile's Skills page until the harness
// status arrived: it listed installed skill-packs and told a person with
// thirty-one skills they had none, because a skill-pack is one of the ways a
// skill gets into a folder and not the only one. `entities/harness` answers the
// same question from what is actually on disk, so the list and the `ScopeBadge`
// that was its only cell are deleted rather than left compiling beside it.
