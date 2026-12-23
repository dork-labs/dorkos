/**
 * Shared test wiring for a full {@link MarketplaceInstaller}.
 *
 * Every collaborator is the real implementation rooted at a temp `dorkHome` —
 * resolver, cache, fetcher, validator, permission preview builder, conflict
 * detector, all five type-specific install flows, the uninstall flow, and the
 * file-scoped transaction engine. Only the external side-effect surfaces are
 * stubbed, because each of them reaches out of the install pipeline entirely:
 *
 * - the fetcher's {@link GitTreeSource} (`lookup`, `fetch`) — the network.
 *   Throwing stubs by default, so a test that accidentally leaves the
 *   local-fixture path fails loudly instead of hitting git.
 * - `extensionCompiler.compile` / `extensionManager.enable` / `.disable` /
 *   `.forgetRunApproval` — the extension subsystem.
 * - `agentCreator.createAgentWorkspace` — the real one pulls in configManager,
 *   boundary validation, and mesh sync.
 * - `AdapterManager` — the real class pulls in the whole relay subsystem.
 *
 * Each stub is a `vi.fn()` returned on {@link InstallerTestHarness.spies}, so a
 * test can both assert it fired and give it behaviour of its own.
 *
 * This file is not a test — it holds no `describe`, and the server's vitest
 * config collects only `*.test.ts`, so importing it never re-runs another
 * file's suite.
 *
 * @module services/marketplace/__tests__/installer-harness
 */
import { vi } from 'vitest';
import { noopLogger, type Logger } from '@dorkos/shared/logger';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { AgentCreationResult } from '../../core/agent-creator.js';
import type { AdapterManager } from '../../relay/adapter-manager.js';
import { ConflictDetector } from '../preview/conflict-detector.js';
import { MarketplaceCache } from '../cache/marketplace-cache.js';
import { MarketplaceInstaller } from '../installer/marketplace-installer.js';
import { MarketplaceSourceManager } from '../sources/marketplace-source-manager.js';
import { PackageFetcher } from '../package-fetcher.js';
import { PackageResolver } from '../package-resolver.js';
import { PermissionPreviewBuilder } from '../preview/permission-preview.js';
import type { GitTreeSource } from '../lib/git/git-tree.js';
import { AdapterInstallFlow } from '../flows/install-adapter.js';
import { AgentInstallFlow } from '../flows/install-agent.js';
import { PluginInstallFlow } from '../flows/install-plugin.js';
import type { UpdateApprovalsPort } from '../flows/approval-carry.js';
import { ShapeInstallFlow } from '../flows/install-shape.js';
import { SkillPackInstallFlow } from '../flows/install-skill-pack.js';
import { UninstallFlow } from '../flows/uninstall/uninstall.js';

/**
 * The stubbed side-effect surfaces, exposed so a test can assert which ones
 * fired and can give any of them behaviour (a throw, a delay, a barrier).
 */
export interface InstallerTestSpies {
  extensionCompile: ReturnType<typeof vi.fn>;
  extensionEnable: ReturnType<typeof vi.fn>;
  /** Called by the uninstall flow for each bundled extension it removes. */
  extensionDisable: ReturnType<typeof vi.fn>;
  createAgentWorkspace: ReturnType<typeof vi.fn>;
  /** The agent flow's `agentRegistry.unregisterAtPath`; resolves `null` by default. */
  agentUnregister: ReturnType<typeof vi.fn>;
  adapterAdd: ReturnType<typeof vi.fn>;
  adapterRemove: ReturnType<typeof vi.fn>;
  /** `listAdapters`, read by the conflict detector; returns `[]` by default. */
  adapterList: ReturnType<typeof vi.fn>;
  /** `getAdapter`, read by the install rollback; returns `undefined` by default. */
  adapterGet: ReturnType<typeof vi.fn>;
  /** `GitTreeSource.lookup` — resolves a ref to a commit. */
  gitLookup: ReturnType<typeof vi.fn>;
  /** `GitTreeSource.fetch` — populates a temp dir and returns its commit. */
  gitFetch: ReturnType<typeof vi.fn>;
}

/** Everything {@link buildInstallerForTests} hands back. */
export interface InstallerTestHarness {
  installer: MarketplaceInstaller;
  /** The plugin flow the installer uses. */
  pluginFlow: PluginInstallFlow;
  uninstallFlow: UninstallFlow;
  dorkHome: string;
  spies: InstallerTestSpies;
  logger: Logger;
  /** Exposed so tests can spy on `fetchPackage` without reaching into private fields. */
  fetcher: PackageFetcher;
  /** Exposed so tests can stub `resolve` to return a git-kind descriptor. */
  resolver: PackageResolver;
  /** The same store the installer uses to resolve sources. */
  sourceManager: MarketplaceSourceManager;
  /** The same package cache the installer uses to stage publisher files. */
  cache: MarketplaceCache;
}

/**
 * The extension manager both the plugin install flow and the uninstall flow
 * hold: the union of what each of them calls.
 */
export type HarnessExtensionManager = ConstructorParameters<
  typeof PluginInstallFlow
>[0]['extensionManager'] &
  ConstructorParameters<typeof UninstallFlow>[0]['extensionManager'];

/** Optional overrides for {@link buildInstallerForTests}. */
export interface InstallerTestOptions {
  /**
   * Use this extension manager instead of the stub, for a test that needs the
   * real approval bookkeeping (a real `ExtensionManager`). The `extensionEnable`
   * and `extensionDisable` spies are then not wired to anything.
   */
  extensionManager?: HarnessExtensionManager;
  /** The running DorkOS version `minDorkosVersion` is checked against; unset skips it. */
  dorkosVersion?: string;
  /** The extension side of an approved update's carry (DOR-4987); none by default. */
  updateApprovals?: UpdateApprovalsPort;
}

/**
 * Wire a full {@link MarketplaceInstaller} with real collaborators rooted at
 * the supplied temp `dorkHome` (see the module header for what is stubbed).
 *
 * @param dorkHome - Temp data directory every install writes under.
 * @param options - Collaborators to use instead of the stubs.
 * @returns The installer plus the stub spies and the two collaborators tests
 *   reach for directly.
 */
export function buildInstallerForTests(
  dorkHome: string,
  options: InstallerTestOptions = {}
): InstallerTestHarness {
  const logger = noopLogger;

  // Marketplace cache + source manager — both just need a dorkHome. They are
  // exercised lightly because local-path fixtures resolve as `kind: 'local'`,
  // bypassing marketplace lookup. Wired in anyway so the full graph runs.
  const sourceManager = new MarketplaceSourceManager(dorkHome);
  const cache = new MarketplaceCache(dorkHome);

  const gitLookup = vi.fn(async () => {
    throw new Error('git lookup must not be called for local fixtures');
  });
  const gitFetch = vi.fn(async () => {
    throw new Error('git fetch must not be called for local fixtures');
  });
  const git: GitTreeSource = { lookup: gitLookup, fetch: gitFetch };

  const fetcher = new PackageFetcher(cache, git, logger);
  const resolver = new PackageResolver(sourceManager, cache);

  // Adapter manager stub — just enough surface for ConflictDetector
  // (`listAdapters`) and the adapter install/uninstall paths (`addAdapter`,
  // `removeAdapter`, and `getAdapter`, which the install rollback reads to
  // undo only what it created).
  const adapterAdd = vi.fn().mockResolvedValue(undefined);
  const adapterRemove = vi.fn().mockResolvedValue(undefined);
  const adapterList = vi.fn().mockReturnValue([]);
  const adapterGet = vi.fn().mockReturnValue(undefined);
  const adapterManager = {
    addAdapter: adapterAdd,
    removeAdapter: adapterRemove,
    listAdapters: adapterList,
    getAdapter: adapterGet,
  } as unknown as AdapterManager;

  const conflictDetector = new ConflictDetector(dorkHome, adapterManager);
  const previewBuilder = new PermissionPreviewBuilder(dorkHome, conflictDetector);

  // Extension compiler / manager stubs — structural interfaces mirrored by
  // `ExtensionCompilerLike` / `ExtensionManagerLike` in install-plugin.ts.
  const extensionCompile = vi
    .fn()
    .mockResolvedValue({ code: 'compiled', sourceHash: 'installer-harness' });
  const extensionEnable = vi.fn().mockResolvedValue({ extension: {}, reloadRequired: false });
  const extensionDisable = vi.fn().mockResolvedValue(undefined);
  const extensionCompiler = { compile: extensionCompile };
  const extensionManager: HarnessExtensionManager = options.extensionManager ?? {
    get: vi.fn().mockReturnValue(undefined),
    enable: extensionEnable,
    disable: extensionDisable,
    forgetRunApproval: vi.fn().mockResolvedValue(undefined),
  };

  // Agent creator stub. Its input is `unknown` because the real creator
  // Zod-parses whatever it is handed, and the agent flow awaits the result
  // without reading it — so the returned manifest only has to be a manifest by
  // type, which is what the cast records.
  const createAgentWorkspace = vi.fn(async (input: unknown): Promise<AgentCreationResult> => {
    const { directory, name } = input as { directory: string; name: string };
    return {
      manifest: { id: 'installer-harness-agent-id', name } as unknown as AgentManifest,
      path: directory,
    };
  });
  const agentCreator = { createAgentWorkspace };

  // Type-specific install flows — real implementations, stub collaborators.
  const pluginFlow = new PluginInstallFlow({
    dorkHome,
    extensionCompiler,
    extensionManager,
    logger,
    ...(options.updateApprovals && { updateApprovals: options.updateApprovals }),
  });
  // The agent registry the agent flow unregisters an earlier, different
  // package's agent through (DOR-2245 review 5). Nothing is registered here.
  const agentUnregister = vi.fn(
    async (_projectPath: string): Promise<{ id: string; directoryDenied: boolean } | null> => null
  );
  const agentFlow = new AgentInstallFlow({
    dorkHome,
    agentCreator,
    agentRegistry: { unregisterAtPath: agentUnregister },
    logger,
  });
  const skillPackFlow = new SkillPackInstallFlow({ dorkHome, logger });
  const adapterFlow = new AdapterInstallFlow({ dorkHome, adapterManager, logger });
  const shapeFlow = new ShapeInstallFlow({ dorkHome, extensionCompiler, logger });
  const uninstallFlow = new UninstallFlow({
    dorkHome,
    extensionManager,
    adapterManager,
    logger,
  });

  const installer = new MarketplaceInstaller({
    dorkHome,
    resolver,
    fetcher,
    previewBuilder,
    pluginFlow,
    agentFlow,
    skillPackFlow,
    adapterFlow,
    shapeFlow,
    uninstallFlow,
    logger,
    ...(options.dorkosVersion !== undefined && { dorkosVersion: options.dorkosVersion }),
  });

  return {
    installer,
    pluginFlow,
    uninstallFlow,
    dorkHome,
    logger,
    fetcher,
    resolver,
    sourceManager,
    cache,
    spies: {
      extensionCompile,
      extensionEnable,
      extensionDisable,
      createAgentWorkspace,
      agentUnregister,
      adapterList,
      adapterGet,
      adapterAdd,
      adapterRemove,
      gitLookup,
      gitFetch,
    },
  };
}
