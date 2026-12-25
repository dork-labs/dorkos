/**
 * The marketplace MCP dependency bundle.
 *
 * The marketplace tool surface itself (`marketplace_search`, `marketplace_get`,
 * `marketplace_list_marketplaces`, `marketplace_list_installed`,
 * `marketplace_recommend`, `marketplace_install`, `marketplace_update`,
 * `marketplace_uninstall`, `marketplace_create_package`, `marketplace_link`) is declared once as the {@link marketplaceDomain}
 * capability set and generated onto both MCP servers by the Capability Registry
 * projection (`core/external-mcp/capability-mcp-tools.ts` and the in-session
 * `capability-mcp-tools.ts`) — there is no marketplace-specific registration
 * glue any more.
 *
 * This module owns only the {@link MarketplaceMcpDeps} bundle those capabilities
 * consume: it is constructed once at server startup in `apps/server/src/index.ts`
 * and threaded through the registry's dependency bag so tool implementations stay
 * decoupled from the rest of the server.
 *
 * @module services/marketplace-mcp/marketplace-mcp-tools
 */
import type { Logger } from '@dorkos/shared/logger';

import type { InstallerLike } from '../marketplace/installer/marketplace-installer.js';
import type { MarketplaceSourceManager } from '../marketplace/sources/marketplace-source-manager.js';
import type { PackageFetcher } from '../marketplace/package-fetcher.js';
import type { MarketplaceCache } from '../marketplace/cache/marketplace-cache.js';
import type { PackageCacheRetention } from '../marketplace/cache/package-cache-retention.js';
import type { UninstallFlow } from '../marketplace/flows/uninstall/uninstall.js';
import type { UpdateFlow } from '../marketplace/flows/update.js';
import type { GlobalConsentRecorder } from '../marketplace/consent/global-plugin-consent.js';
import type { AskAboutWithheldGlobalPluginsOptions } from '../marketplace/consent/ask-withheld-global-plugins.js';
import type { UpdateNoticeMode } from '../marketplace/update-notices/update-notices.js';
import type { AgentScopeRef } from '../marketplace/installed-scanner.js';
import type { NotifyPluginsChanged } from '../marketplace/types.js';
import type { DevLinkService } from '../marketplace/dev-links/index.js';

import type { ConfirmationProvider } from './confirmation-provider.js';

/**
 * Dependency bundle for the marketplace MCP tools. Mirrors the existing
 * `AgentToolDeps` pattern in `services/runtimes/claude-code/mcp-tools/types.ts`
 * but is scoped to the marketplace surface so tool handlers do not need to
 * pull in unrelated services.
 *
 * Constructed once at server startup and threaded through the Capability
 * Registry's dependency bag, from which the marketplace capabilities read it.
 */
export interface MarketplaceMcpDeps {
  /** Resolved DorkOS data directory (`.claude/rules/dork-home.md`). */
  dorkHome: string;
  /**
   * Whether the marketplace went off after it started (its extension system's
   * first scan failed), read per call: its tools then refuse as when it never
   * started. Absent means it stays on.
   */
  isOff?: () => boolean;
  /** Installer orchestrator used by `marketplace_install` and `marketplace_get`. */
  installer: InstallerLike;
  /** Source manager for `marketplace_list_marketplaces`. */
  sourceManager: MarketplaceSourceManager;
  /** Fetcher used to refresh marketplace.json before search. */
  fetcher: PackageFetcher;
  /** Cache used by search/get when reading marketplace.json. */
  cache: MarketplaceCache;
  /** Uninstall flow used by `marketplace_uninstall`. */
  uninstallFlow: UninstallFlow;
  /**
   * The server's one update flow, shared with the HTTP routes so both surfaces
   * share its check memos and its server-wide cap on concurrent checks. Used by
   * `marketplace_update` and by `marketplace_list_installed` with `checkUpdates`;
   * a source's "Check now" (`marketplace.create_source_refresh`) clears its memos,
   * and one package's update check (`marketplace.create_update_check`) runs it.
   */
  updateFlow: Pick<UpdateFlow, 'run' | 'planInstallations' | 'applyPlan' | 'clearMemos'>;
  /** Confirmation provider that gates mutation tools. */
  confirmationProvider: ConfirmationProvider;
  /**
   * Records a person's approval of what a global package runs when they grant
   * an install or update card, so it loads into sessions without a second card
   * (`marketplace/global-plugin-consent.ts`, DOR-2306). Never called for a
   * `preApproved` call: nobody was shown anything.
   */
  consent: GlobalConsentRecorder;
  /**
   * Fired after an approved `marketplace_install` / `marketplace_uninstall`
   * succeeds, and once per reinstall an approved `marketplace_update` lands, so a package an agent installs is set up exactly as one installed
   * from the app. The same notifier the HTTP router receives (DOR-2057).
   */
  onPluginsChanged: NotifyPluginsChanged;
  /**
   * Registered agent scopes whose `.dork/plugins` the cross-scope installed
   * listing should walk (typically `meshCore.listWithPaths()`). Resolved lazily
   * per call so agents registered after startup are included. When absent — mesh
   * disabled — `marketplace_list_installed` reports global installs only.
   */
  listAgentScopes?: () => AgentScopeRef[];
  /**
   * The person's `marketplace.updateNotices` (DOR-3069), read fresh on every
   * call. Absent reads as the default, `all`.
   */
  updateNoticeMode?: () => UpdateNoticeMode;
  /**
   * Creates and removes dev links (DOR-2696), shared with the HTTP routes.
   * Absent where the marketplace runs without extensions; `marketplace_link`
   * then refuses.
   */
  devLinks?: DevLinkService;
  /**
   * The package cache's cleanup, whose state the cache read reports
   * (`GET /api/marketplace/cache`) and whose sweep `POST /cache/prune` runs.
   * Absent in a test that does not read it.
   */
  cacheRetention?: Pick<PackageCacheRetention, 'status' | 'sweep'>;
  /**
   * How a held-back global package's card is raised when a person asks for it
   * (`POST /api/marketplace/held-back/{name}/review`), and what runs after a
   * yes. Absent in a test that does not raise one.
   */
  heldBackCards?: Pick<AskAboutWithheldGlobalPluginsOptions, 'approvals' | 'onGranted'>;
  /** Structured logger. */
  logger: Logger;
}
