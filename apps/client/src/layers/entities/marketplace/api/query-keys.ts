/**
 * TanStack Query key factory for marketplace entity queries.
 *
 * @module entities/marketplace/api
 */
export const marketplaceKeys = {
  all: ['marketplace'] as const,

  packages: () => [...marketplaceKeys.all, 'packages'] as const,
  packageList: () => [...marketplaceKeys.packages(), 'list'] as const,
  packageDetail: (name: string) => [...marketplaceKeys.packages(), 'detail', name] as const,

  preview: () => [...marketplaceKeys.all, 'preview'] as const,
  // The preview reflects the CURRENT installed state at the target scope, so the
  // install options (esp. `projectPath`) are part of the identity — otherwise a
  // scope toggle in the install dialog would return the prior scope's cached
  // conflicts (global vs agent-local differ). Omit the object when empty so the
  // common global preview keeps a stable, noise-free key.
  permissionPreview: (
    name: string,
    opts?: { marketplace?: string; source?: string; projectPath?: string }
  ) =>
    opts && Object.keys(opts).length > 0
      ? ([...marketplaceKeys.preview(), name, opts] as const)
      : ([...marketplaceKeys.preview(), name] as const),

  // `projectPath` scopes the result to a project's local agent directory.
  // Omitting it returns the global `{dorkHome}/plugins` + `/agents` set.
  // Including it adds the path dimension so global and per-project caches
  // remain independent and stale data cannot leak between projects.
  installed: (projectPath?: string) =>
    projectPath
      ? ([...marketplaceKeys.all, 'installed', { projectPath }] as const)
      : ([...marketplaceKeys.all, 'installed'] as const),

  // Every installation (every scope) with its integrity (DOR-2197). Under the
  // `installed` prefix on purpose: whatever refreshes the installed list
  // (install, uninstall, update) refreshes whether its files still match.
  integrity: () => [...marketplaceKeys.all, 'installed', 'integrity'] as const,

  // Every installation of a single package across scopes, enriched with
  // `provides`. Scoped by name only — the cross-scope detail endpoint takes
  // no projectPath — so it caches independently of the installed list.
  installedDetail: (name: string) => [...marketplaceKeys.all, 'installed', 'detail', name] as const,

  sources: () => [...marketplaceKeys.all, 'sources'] as const,

  // Every global package held back from sessions, with what it runs and what
  // a decision binds (DOR-2306). Under `installed`, so whatever refreshes the
  // installed list refreshes this too.
  heldBack: () => [...marketplaceKeys.all, 'installed', 'held-back'] as const,
  // Under `installed`, so whatever refreshes the installed list refreshes the
  // notices too: an update installed drops its card (DOR-3069).
  updateNotices: () => [...marketplaceKeys.all, 'installed', 'update-notices'] as const,

  // Every dev link and its state (DOR-2696). Under `installed`, so whatever
  // refreshes the installed list (install, uninstall, link, unlink, a reload)
  // refreshes this too.
  devLinks: () => [...marketplaceKeys.all, 'installed', 'dev-links'] as const,

  // The update check for the installations in one view: every scope (no
  // projectPath, what the Installed view lists) or one project's merged view.
  // A sibling of `installed`, not under it, so refreshing the installed list
  // never re-runs the check (which reaches out to every package's source).
  updates: (projectPath?: string) =>
    projectPath
      ? ([...marketplaceKeys.all, 'updates', { projectPath }] as const)
      : ([...marketplaceKeys.all, 'updates'] as const),

  // Mutation key for applying updates, so every in-flight apply can be found
  // (`useApplyingInstallPaths`) however many rows started one.
  applyUpdates: () => [...marketplaceKeys.all, 'apply-updates'] as const,
  // Mutation key for undoing an update, so each row finds its own undo in flight (DOR-4852).
  revertUpdate: () => [...marketplaceKeys.all, 'revert-update'] as const,
};
