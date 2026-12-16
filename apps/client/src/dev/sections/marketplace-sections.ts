import type { PlaygroundSection } from '../playground-registry';

/**
 * Marketplace component sections for the dev playground TOC and Cmd+K search.
 *
 * Section IDs must equal `slugify(title)` — verified by the playground-registry test suite.
 * Slugify collapses camelCase component names to a single lowercase string with no hyphens,
 * and converts spaces to hyphens (e.g. "Package Primitives" → "package-primitives").
 *
 * Sources: MarketplaceShowcases — PackageCard, PackageTypeBadge, PackageGrid,
 * FeaturedRail, PackageDetailSheet, InstallConfirmationDialog,
 * PermissionPreviewSection, InstalledPackagesView, ConfirmUpdatesDialog, MarketplaceSourcesView,
 * MarketplaceToolbar, MarketplaceSidebar, Package Primitives.
 */
export const MARKETPLACE_SECTIONS: PlaygroundSection[] = [
  {
    id: 'packagecard',
    title: 'PackageCard',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['package', 'card', 'featured', 'installed', 'marketplace', 'browse'],
  },
  {
    id: 'packagetypebadge',
    title: 'PackageTypeBadge',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['package', 'type', 'badge', 'agent', 'plugin', 'skill-pack', 'adapter'],
  },
  {
    id: 'packagegrid',
    title: 'PackageGrid',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['package', 'grid', 'browse', 'loading', 'error', 'empty', 'catalog'],
  },
  {
    id: 'featuredrail',
    title: 'FeaturedRail',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['featured', 'rail', 'hero', 'carousel', 'marketplace'],
  },
  {
    id: 'packagedetailsheet',
    title: 'PackageDetailSheet',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['package', 'detail', 'sheet', 'slide-over', 'install', 'uninstall', 'permissions'],
  },
  {
    id: 'installconfirmationdialog',
    title: 'InstallConfirmationDialog',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['install', 'confirmation', 'dialog', 'modal', 'conflicts', 'permissions', 'preview'],
  },
  {
    id: 'permissionpreviewsection',
    title: 'PermissionPreviewSection',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['permission', 'preview', 'section', 'conflicts', 'secrets', 'hosts', 'install'],
  },
  {
    id: 'skillshellallows',
    title: 'SkillShellAllows',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['skill', 'allowed-tools', 'bash', 'shell', 'reason', 'approval', 'install'],
  },
  {
    id: 'installedpackagesview',
    title: 'InstalledPackagesView',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['installed', 'packages', 'view', 'uninstall', 'update', 'manage', 'outdated'],
  },
  {
    id: 'library-security-notes',
    title: 'Library security notes',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['npm', 'audit', 'vulnerability', 'security', 'libraries', 'install', 'warning'],
  },
  {
    id: 'installed-security-fixes',
    title: 'Installed security fixes',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['security', 'fix', 'skipped', 'update anyway', 'installed', 'update'],
  },
  {
    id: 'securityupdatelist',
    title: 'SecurityUpdateList',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['security', 'fix', 'inbox', 'needs you', 'skip', 'update', 'card'],
  },
  {
    id: 'confirmupdatesdialog',
    title: 'ConfirmUpdatesDialog',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['update', 'all', 'confirm', 'dialog', 'installed', 'outdated', 'version'],
  },
  {
    id: 'keepfilesdialog',
    title: 'KeepFilesDialog',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['kept', 'files', 'keep', 'mine', 'unproven', 'local', 'held back', 'installed'],
  },
  {
    id: 'dev-links',
    title: 'Dev links',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['dev link', 'folder', 'link', 'unlink', 'reload', 'installed copy', 'develop'],
  },
  {
    id: 'marketplacesourcesview',
    title: 'MarketplaceSourcesView',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['marketplace', 'sources', 'registry', 'git', 'add', 'remove', 'manage'],
  },
  {
    id: 'marketplacetoolbar',
    title: 'MarketplaceToolbar',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['dork', 'hub', 'toolbar', 'search', 'sort', 'query'],
  },
  {
    id: 'marketplacesidebar',
    title: 'MarketplaceSidebar',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: ['sidebar', 'takeover', 'facet', 'filter', 'type', 'category', 'marketplace'],
  },
  {
    id: 'package-primitives',
    title: 'Package Primitives',
    page: 'marketplace',
    category: 'Marketplace',
    keywords: [
      'package',
      'loading',
      'skeleton',
      'empty',
      'error',
      'state',
      'primitive',
      'marketplace',
    ],
  },
];
