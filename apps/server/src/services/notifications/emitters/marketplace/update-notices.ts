/**
 * The notices the background update check raises (DOR-3069, DOR-3829).
 *
 * A security fix is `notable`: the arrival, an OS notification while the
 * person is away (the app's Needs-you card for it is DOR-3069's second half).
 * Every newly found version, a security fix's included, is one `quiet` row per
 * check, for the Activity history. Neither
 * leaves the app (`relay: 'never'` in v1), and neither carries the marketplace's
 * own summary: that is outsider text, shown labelled on the card, never here.
 *
 * @module services/notifications/emitters/marketplace/update-notices
 */
import { revealHiddenCharacters } from '@dorkos/shared/marketplace-schemas';
import type { NotificationRegistryEntry } from '../../notification-registry.js';

/** One package a notice names. */
export interface UpdateNoticePackage {
  /** The package, as its installation names it. */
  name: string;
  /** The installed version. */
  from: string;
  /** The version on offer. */
  to: string;
}

/** The payloads of the marketplace update notices. */
export interface MarketplaceUpdatePayloads {
  'marketplace.security_update': UpdateNoticePackage & {
    /** The installation, so one install's fix is one notice. */
    installPath: string;
    /** The newest security release the update reaches; a newer one is news again. */
    fix: string;
  };
  'marketplace.updates_available': {
    /** The newly found updates, never empty. */
    packages: UpdateNoticePackage[];
  };
}

/** The most packages a row names before it says how many more. */
const NAMED_IN_ROW = 2;

/** The longest name or version a notice shows before it is cut. */
const SHOWN_MAX = 64;

/**
 * A package name or version as a notice shows it: the package's or the
 * marketplace's own text, hidden characters written out and long text cut.
 */
function shown(text: string): string {
  const revealed = [...revealHiddenCharacters(text)];
  return revealed.length > SHOWN_MAX
    ? `${revealed.slice(0, SHOWN_MAX).join('')}…`
    : revealed.join('');
}

/** A full commit SHA, which a version can be for a package that declares none. */
const COMMIT_RE = /^[0-9a-f]{40}$/;

/**
 * A version as the app's Installed tab writes it (`formatCheckVersion`):
 * `v1.4.2`, or a commit cut to its first seven characters.
 */
function shownVersion(version: string): string {
  if (COMMIT_RE.test(version)) return version.slice(0, 7);
  return shown(version.startsWith('v') ? version : `v${version}`);
}

/**
 * A package as the app names it (`humanizePackageName`): its scope dropped,
 * dashes to spaces, each word capitalised. "code-reviewer" is "Code Reviewer".
 */
function shownName(name: string): string {
  const base =
    name
      .replace(/^@[^/]+\//, '')
      .split('/')
      .pop() ?? name;
  const words = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  return shown(words.map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' '));
}

/** `Flow v1.4.0 → v1.5.0` (or `Flow: v1.4.0 → v1.5.0`), for one package. */
function line(pkg: UpdateNoticePackage, separator = ' '): string {
  return `${shownName(pkg.name)}${separator}${shownVersion(pkg.from)} → ${shownVersion(pkg.to)}`;
}

/** As long as the Inbox keeps a row (`NOTIFICATION_RETENTION_DAYS`, 30). */
const UPDATE_NOTICE_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

/** The entries, spread into the registry's `ENTRIES`. */
export const MARKETPLACE_UPDATE_ENTRIES: {
  'marketplace.security_update': NotificationRegistryEntry<'marketplace.security_update'>;
  'marketplace.updates_available': NotificationRegistryEntry<'marketplace.updates_available'>;
} = {
  'marketplace.security_update': {
    kind: 'marketplace.security_update',
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: (p) => ({ subjectId: p.installPath }),
    title: (p) => `Security fix for ${shownName(p.name)}`,
    body: (p) => `${shownVersion(p.from)} → ${shownVersion(p.to)}`,
    // One notice per installation, offered version and newest fix: a fix marked
    // later on a version already offered is news, the same one again is not.
    dedupeKey: (p) => `marketplace-security:${p.installPath}:${p.to}:${p.fix}`,
    dedupeWindowMs: UPDATE_NOTICE_DEDUPE_MS,
    relay: 'never',
  },
  'marketplace.updates_available': {
    kind: 'marketplace.updates_available',
    tier: 'quiet',
    storage: 'event',
    subjectType: 'system',
    locate: () => ({ subjectId: 'marketplace-updates' }),
    // The designer's copy (DOR-3829): one package named in full, or a count
    // that names two and says how many more. Neutral: it never says "security",
    // since a fix also has its own Inbox card.
    // The list sits in the body: a row cuts a long title, and "and 3 more"
    // is the part that must not be cut.
    title: (p) =>
      p.packages.length === 1
        ? `Update for ${line(p.packages[0]!, ': ')}`
        : `Updates for ${p.packages.length} packages`,
    body: (p) => {
      if (p.packages.length === 1) return undefined;
      const named = p.packages.slice(0, NAMED_IN_ROW).map((pkg) => line(pkg));
      const more = p.packages.length - NAMED_IN_ROW;
      return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
    },
    dedupeKey: (p) =>
      `marketplace-updates:${p.packages
        .map((pkg) => `${pkg.name}@${pkg.to}`)
        .sort()
        .join(',')}`,
    dedupeWindowMs: UPDATE_NOTICE_DEDUPE_MS,
    relay: 'never',
  },
};
