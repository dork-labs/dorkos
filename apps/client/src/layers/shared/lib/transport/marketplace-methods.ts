/**
 * Marketplace Transport methods factory.
 *
 * Wraps the `/api/marketplace/*` HTTP API (spec 02) with typed calls on the
 * generated API client (DOR-5473). A package name is escaped into its path
 * segment because marketplace package names follow the npm convention and may
 * contain `/` (e.g. `@org/name`).
 *
 * @module shared/lib/transport/marketplace-methods
 */
import type {
  AggregatedPackage,
  MarketplacePackageDetail,
  InstallOptions,
  InstallResult,
  UninstallOptions,
  ListInstalledOptions,
  CheckFilesOptions,
  CheckFilesResult,
  KeepFilesOptions,
  KeepFilesResult,
  HeldBackPackage,
  UpdateNoticesView,
  DevLinkCreateInput,
  DevLinkListing,
  DevLinkPreviewInput,
  DevLinkPreviewResponse,
  DevLinkScopeInput,
  DevLinkStatus,
  DevUnlinkResult,
  UninstallResult,
  ApplyUpdatesOptions,
  InstallationUpdatesResult,
  RevertUpdateOptions,
  RevertUpdateResult,
  InstalledPackage,
  AddSourceInput,
  AddedMarketplaceSource,
  ListedMarketplaceSource,
  RefreshedMarketplaceSource,
} from '@dorkos/shared/marketplace-schemas';
import type { CapabilityApprovalRequired, DevLinkCreateResult } from '@dorkos/shared/transport';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';
import { createTransportApiClient } from './api-client';

// The five marketplace lists come in pages (DOR-4982); the app shows each
// whole, so these read every page, in the list's own order.

/** Create all Marketplace methods bound to a base URL. */
export function createMarketplaceMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  /** One page of a paged list, as the list's own rows key names them. */
  type Paged<Key extends string, Row> = { [K in Key]: Row[] } & { nextCursor: string | null };

  return {
    // --- Browse / discovery ---

    async listMarketplacePackages(): Promise<AggregatedPackage[]> {
      type Page = { packages: AggregatedPackage[]; nextCursor: string | null };
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.browse', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.packages,
        '/marketplace/packages'
      );
      return rows;
    },

    async getMarketplacePackage(
      name: string,
      marketplace?: string
    ): Promise<MarketplacePackageDetail> {
      return (await api.call('marketplace.read_package', {
        path: { name },
        query: { marketplace },
      })) as MarketplacePackageDetail;
    },

    // --- Preview ---

    async previewMarketplacePackage(
      name: string,
      opts?: InstallOptions
    ): Promise<MarketplacePackageDetail> {
      return (await api.call('marketplace.previewPackages', {
        path: { name },
        body: opts ?? {},
      })) as MarketplacePackageDetail;
    },

    // --- Install ---

    async installMarketplacePackage(name: string, opts?: InstallOptions): Promise<InstallResult> {
      return (await api.call('marketplace.installPackages', {
        path: { name },
        body: opts ?? {},
      })) as InstallResult;
    },

    // --- Uninstall ---

    async uninstallMarketplacePackage(
      name: string,
      opts?: UninstallOptions
    ): Promise<UninstallResult> {
      return (await api.call('marketplace.createPackagesUninstall', {
        path: { name },
        body: opts ?? {},
      })) as UninstallResult;
    },

    // --- Updates ---

    async checkMarketplaceUpdates(projectPath?: string): Promise<InstallationUpdatesResult> {
      return (await api.call('marketplace.check_updates', {
        query: { projectPath },
      })) as InstallationUpdatesResult;
    },

    async applyMarketplaceUpdates({
      targets,
      projectPath,
    }: ApplyUpdatesOptions): Promise<InstallationUpdatesResult> {
      // `apply: true` is the route's literal switch: a POST without it is
      // refused, so an empty or mistyped body can never reinstall anything.
      // Each target carries what the person was shown, sent back untouched.
      const result = (await api.call('marketplace.createUpdates', {
        body: { apply: true, targets, ...(projectPath !== undefined && { projectPath }) },
      })) as InstallationUpdatesResult | { status: string };
      // A 202 is the answer for an agent, whose update waits on an approval
      // card. The app is the person, so it should never get one; if it does,
      // say so rather than hand back a result with nothing in it.
      if (!('checks' in result)) {
        throw new Error('These updates wait for approval. Nothing changed.');
      }
      return result;
    },

    async reviewHeldBackPackage(name: string): Promise<void> {
      await api.call('marketplace.review_held_back', { path: { name } });
    },

    // --- Dev links (DOR-2696) ---

    async listDevLinks(): Promise<DevLinkListing> {
      type Page = DevLinkListing & { nextCursor: string | null };
      const { first, rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.list_dev_links', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.links,
        '/marketplace/dev-links'
      );
      const { nextCursor: _next, ...listing } = first;
      return { ...listing, links: rows };
    },

    async previewDevLink(input: DevLinkPreviewInput): Promise<DevLinkPreviewResponse> {
      return (await api.call('marketplace.create_dev_link_preview', {
        body: input,
      })) as DevLinkPreviewResponse;
    },

    async linkDevLink(input: DevLinkCreateInput): Promise<DevLinkCreateResult> {
      // A `201` and a `202` both read as success, so the two outcomes are told
      // apart by the body: the tier gate's `202` carries
      // `status: 'approval_required'`, a made link never has a `status`.
      const body = (await api.call('marketplace.createDevLinks', { body: input })) as
        DevLinkStatus | CapabilityApprovalRequired;
      return 'status' in body && body.status === 'approval_required'
        ? { status: 'approval_required', approval: body }
        : { status: 'linked', link: body as DevLinkStatus };
    },

    async unlinkDevLink(name: string, input: DevLinkScopeInput): Promise<DevUnlinkResult> {
      return (await api.call('marketplace.delete_dev_link', {
        path: { name },
        query: { scope: input.scope, projectPath: input.projectPath },
      })) as DevUnlinkResult;
    },

    // --- Installed packages ---

    async listInstalledPackages(
      projectPath?: string,
      opts?: ListInstalledOptions
    ): Promise<InstalledPackage[]> {
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.list_installations', {
            query: {
              projectPath,
              verify: opts?.verify ? 'true' : undefined,
              cursor,
              limit: LIST_PAGE_LIMIT,
            },
          })) as Paged<'packages', InstalledPackage>,
        (p) => p.packages,
        '/marketplace/installed'
      );
      return rows;
    },

    async checkPackageFiles(name: string, opts?: CheckFilesOptions): Promise<CheckFilesResult> {
      return (await api.call('marketplace.check_files', {
        path: { name },
        body: opts ?? {},
      })) as CheckFilesResult;
    },

    async revertMarketplaceUpdate(
      name: string,
      opts: RevertUpdateOptions
    ): Promise<RevertUpdateResult> {
      // The document also lists the hold's 428, which the window's `fetch` waits through.
      return (await api.call('marketplace.revert_update', {
        path: { name },
        body: opts,
      })) as RevertUpdateResult;
    },

    async keepPackageFiles(name: string, opts: KeepFilesOptions): Promise<KeepFilesResult> {
      return (await api.call('marketplace.createPackagesKeepFiles', {
        path: { name },
        body: opts,
      })) as KeepFilesResult;
    },

    async listHeldBackPackages(): Promise<HeldBackPackage[]> {
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.list_held_back', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Paged<'packages', HeldBackPackage>,
        (p) => p.packages,
        '/marketplace/held-back'
      );
      return rows;
    },

    async listUpdateNotices(): Promise<UpdateNoticesView> {
      // The security fixes come a page at a time; the rest rides every page.
      type Page = UpdateNoticesView & { nextCursor: string | null };
      const { first, rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.list_update_notices', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.security,
        '/marketplace/update-notices'
      );
      const { nextCursor: _next, ...view } = first;
      return { ...view, security: rows };
    },

    async skipSecurityUpdate(installPath: string, version: string): Promise<void> {
      await api.call('marketplace.skip_security_update', { body: { installPath, version } });
    },

    async listPackageInstallations(name: string): Promise<InstalledPackage[]> {
      const answer = (await api.call('marketplace.read_installed', {
        path: { name },
        query: {},
      })) as { installations: InstalledPackage[] };
      return answer.installations;
    },

    // --- Sources ---

    async listMarketplaceSources(): Promise<ListedMarketplaceSource[]> {
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('marketplace.list_sources', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Paged<'sources', ListedMarketplaceSource>,
        (p) => p.sources,
        '/marketplace/sources'
      );
      return rows;
    },

    async addMarketplaceSource(input: AddSourceInput): Promise<AddedMarketplaceSource> {
      return (await api.call('marketplace.createSources', {
        body: input,
      })) as AddedMarketplaceSource;
    },

    /**
     * The name goes in the body, never the path: a name saved by an older
     * DorkOS may hold a `/`, and Remote Access refuses an encoded `/` in a URL
     * path (DOR-4212). {@link removeMarketplaceSource} sends it in the query.
     */
    async refreshMarketplaceSource(name: string): Promise<RefreshedMarketplaceSource> {
      return (await api.call('marketplace.create_source_refresh', {
        body: { name },
      })) as RefreshedMarketplaceSource;
    },

    /** The route answers 204, so there is no body to read back. */
    async removeMarketplaceSource(name: string): Promise<void> {
      await api.call('marketplace.deleteSourcesByQuery', { query: { name } });
    },
  };
}
