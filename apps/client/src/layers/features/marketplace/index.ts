/**
 * Marketplace feature — browse experience, package detail drawer, and install flows.
 *
 * Exports the root `Marketplace` component (compose into a page widget), the
 * `useMarketplaceParams` hook + `marketplaceSearchSchema` that persist browse
 * state in the URL, and the `useMarketplaceStore` Zustand hook for transient
 * install-flow state.
 *
 * @module features/marketplace
 */
export { Marketplace } from './ui/Marketplace';
export { MarketplaceSidebar } from './ui/MarketplaceSidebar';
export { PackageCard } from './ui/PackageCard';
export { InstalledPackagesView } from './ui/InstalledPackagesView';
export { MarketplaceSourcesView } from './ui/MarketplaceSourcesView';
// The unlink confirmation, for surfaces outside the Marketplace that show a
// dev link (the extension page strip, DOR-2696).
export { UnlinkDialog } from './ui/UnlinkDialog';
export type { UnlinkTarget, UnlinkDialogProps } from './ui/UnlinkDialog';
export { useMarketplaceStore } from './model/marketplace-store';
export { useMarketplaceParams } from './model/use-marketplace-params';
export { marketplaceSearchSchema } from './model/marketplace-search';
export type { MarketplaceTypeFilter, MarketplaceSort } from './model/marketplace-search';
export { cutOnWord, securityFixSummary, SECURITY_SUMMARY_SHOWN_MAX } from './lib/security-fix-copy';
export { formatCheckVersion, installationPlace } from './lib/installed-updates';
