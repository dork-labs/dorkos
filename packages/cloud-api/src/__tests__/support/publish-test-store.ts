/**
 * The state and rules behind the Publish test service: every rule `publish.ts`
 * states. Made-up data; its hosts are under the reserved `.invalid` suffix.
 */
import { createHash, randomBytes } from 'node:crypto';

import * as api from '../../publish.js';

/** A key the test service knows. An ended key answers exactly as a wrong one. */
export interface TestPublishKey {
  value: string;
  id: string;
  accountId: string;
  label: string;
  abilities: readonly string[];
  ended?: boolean;
}

/** The limits a test service states unless told otherwise. */
export const TEST_PUBLISH_LIMITS: api.PublishLimits = {
  versionBytes: 1_000_000,
  versionFiles: 100,
  pages: 10,
  totalBytes: 5_000_000,
  openUploads: 5,
  versionsKept: 3,
  listEntries: 50,
  listDomains: 10,
  callsPerMinute: 600,
};

/** A few public suffixes and mail providers; the hosted service reads full lists. */
const PUBLIC_SUFFIXES = new Set(['com', 'org', 'net', 'co.uk', 'github.io', 'example']);
const PUBLIC_MAIL = new Set(['mail.example', 'freemail.example.com']);
/** The service's own domains: content, API and mail. */
const REFUSED_DOMAINS = new Set(['pages.example.invalid', 'publish.example.invalid']);

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

export interface Version {
  version: number;
  files: api.PublishFile[];
  digest: string;
  bytes: number;
  publishedAt: string;
  publishedBy: string;
}

export interface Page {
  id: string;
  accountId: string;
  title: string;
  linkKey: string;
  list: api.PublishListEntry[];
  password: string | null;
  passwordGeneration: number;
  link: boolean;
  versions: Version[];
  newest: number;
  pinned: number | null;
  createdAt: string;
  lastChangedAt: string;
  lastChangedBy: string;
  opens: { at: string; way: 'owner' | 'list' | 'password'; email?: string }[];
}

export interface Upload {
  id: string;
  accountId: string;
  pageId?: string;
  title?: string;
  files: api.PublishFile[];
  expiresAt: number;
}

export interface Widening {
  id: string;
  accountId: string;
  pageId: string;
  call: { kind: string; body: Record<string, unknown> & { expect: api.PublishPageExpect } };
  state: 'pending' | 'approved' | 'declined' | 'expired' | 'page_changed';
  expiresAt: number;
  decidedAt?: string;
}

/** A refusal, thrown inside a handler and answered as a Problem. */
export class Refusal {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly title: string,
    readonly fields: Record<string, unknown> = {}
  ) {}
}

export const notFound = () => new Refusal(404, 'not_found', 'Not found.');
export const malformed = (reason?: string) =>
  new Refusal(
    400,
    'malformed_request',
    'This request could not be read.',
    reason ? { reason } : {}
  );
export const overLimit = (limit: string, max: number) =>
  new Refusal(422, 'publish_limit', 'This is past a stated limit.', { limit, max });

/** Every page, upload, blob and widening request, and the rules over them. */
export class PublishStore {
  readonly pages = new Map<string, Page>();
  readonly uploads = new Map<string, Upload>();
  readonly widenings = new Map<string, Widening>();
  /** Kept per account, so step one never says what another account holds. */
  private readonly blobs = new Map<string, Map<string, Uint8Array>>();
  private nextId = 1;

  constructor(
    readonly limits: api.PublishLimits,
    readonly now: () => Date,
    readonly linkAvailable: boolean
  ) {}

  iso = () => this.now().toISOString();
  id = (prefix: string) => `${prefix}_${String(this.nextId++).padStart(6, '0')}`;
  newLinkKey = () =>
    Array.from(randomBytes(26), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('');

  blobsOf(accountId: string) {
    let store = this.blobs.get(accountId);
    if (!store) this.blobs.set(accountId, (store = new Map()));
    return store;
  }

  shown = (page: Page) => this.versionOf(page, page.pinned ?? page.newest);

  waysIn = (page: Page) => ({
    list: page.list.length > 0 && !page.link,
    password: page.password !== null,
    link: page.link,
  });

  view(page: Page): api.PublishPage {
    const shown = this.shown(page);
    return {
      id: page.id,
      title: page.title,
      link: `https://${page.linkKey}.pages.example.invalid/`,
      linkKey: page.linkKey,
      waysIn: this.waysIn(page),
      list: [...page.list],
      newestVersion: page.newest,
      pinnedVersion: page.pinned,
      shownVersion: shown.version,
      shownDigest: shown.digest,
      passwordGeneration: page.passwordGeneration,
      createdAt: page.createdAt,
      lastChangedAt: page.lastChangedAt,
      lastChangedBy: page.lastChangedBy,
      limits: this.limits,
    };
  }

  /** The page this account may see, or the one answer for missing and not yours. */
  ownPage(accountId: string, pageId: string): Page {
    const page = this.pages.get(pageId);
    if (!page || page.accountId !== accountId) throw notFound();
    return page;
  }

  versionOf(page: Page, n: number): Version {
    const found = page.versions.find((v) => v.version === n);
    if (!found) throw notFound();
    return found;
  }

  checkExpect(page: Page, expect: api.PublishPageExpect) {
    // Both sides are built in the schema's key order, so their JSON compares whole.
    const live = JSON.stringify(api.publishExpectOf(this.view(page)));
    if (JSON.stringify(api.PublishPageExpectSchema.parse(expect)) !== live) {
      throw new Refusal(412, 'page_changed', 'The page changed since you looked.');
    }
  }

  /** The ability a pin, unpin or update needs, decided against the live page. */
  showAbility = (page: Page, nextDigest: string): api.PublishAbility =>
    api.publishNeedsShare(this.waysIn(page), this.shown(page).digest, nextDigest)
      ? 'pages:share'
      : 'pages:publish';

  touch(page: Page, by: string) {
    page.lastChangedAt = this.iso();
    page.lastChangedBy = by;
  }

  newPassword(page: Page): string {
    page.password = randomBytes(12).toString('base64url');
    page.passwordGeneration += 1;
    return page.password;
  }

  // -- The effects of each widening call, shared by the direct call and an
  //    approved widening request. Each runs after expect was checked.

  setWays(page: Page, body: { password?: boolean; link?: boolean }) {
    if (body.link === true) {
      if (!this.linkAvailable) throw malformed('link_not_available');
      const hadPassword = page.password !== null;
      page.link = true;
      page.password = null;
      return hadPassword ? { passwordCleared: true as const } : {};
    }
    if (body.link === false) {
      page.link = false;
    } else if (body.password === true) {
      if (page.link) throw malformed('link_on');
      if (page.password !== null) throw malformed('password_on');
      return { password: this.newPassword(page) };
    } else {
      page.password = null;
    }
    return {};
  }

  addEntry(page: Page, add: api.PublishListEntry) {
    const value = add.value.toLowerCase();
    if (add.kind === 'address' && !/^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) {
      throw malformed('entry_invalid');
    }
    if (add.kind === 'domain') {
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)) throw malformed('entry_invalid');
      if (PUBLIC_SUFFIXES.has(value)) throw malformed('public_suffix');
      if (PUBLIC_MAIL.has(value)) throw malformed('public_mail_provider');
      if (REFUSED_DOMAINS.has(value)) throw malformed('domain_refused');
    }
    if (page.list.some((e) => e.kind === add.kind && e.value === value)) return {};
    const domains = page.list.filter((e) => e.kind === 'domain').length;
    if (page.list.length >= this.limits.listEntries) {
      throw overLimit('list_entries', this.limits.listEntries);
    }
    if (add.kind === 'domain' && domains >= this.limits.listDomains) {
      throw overLimit('list_domains', this.limits.listDomains);
    }
    page.list.push({ kind: add.kind, value });
    return add.kind === 'domain' ? { notice: 'anyone_at_domain' as const } : {};
  }

  removeEntry(page: Page, remove: api.PublishListEntry) {
    const value = remove.value.toLowerCase();
    page.list = page.list.filter((e) => !(e.kind === remove.kind && e.value === value));
    const still =
      remove.kind === 'address'
        ? page.list.find((e) => e.kind === 'domain' && value.endsWith(`@${e.value}`))
        : undefined;
    return still ? { stillLetInBy: still } : {};
  }

  // -- Publishing.

  /** Commit an upload whose blobs are all present and whose digest matched. */
  commit(upload: Upload, digest: string, by: string, page: Page | undefined) {
    const own = [...this.pages.values()].filter((p) => p.accountId === upload.accountId);
    if (!page && own.length >= this.limits.pages) throw overLimit('pages', this.limits.pages);
    const bytes = upload.files.reduce((sum, f) => sum + f.bytes, 0);
    const held = own.reduce((sum, p) => sum + p.versions.reduce((s, v) => s + v.bytes, 0), 0);
    if (held + bytes > this.limits.totalBytes) {
      throw overLimit('total_bytes', this.limits.totalBytes);
    }
    const target: Page = page ?? {
      id: this.id('pg'),
      accountId: upload.accountId,
      title: upload.title!,
      linkKey: this.newLinkKey(),
      list: [],
      password: null,
      passwordGeneration: 0,
      link: false,
      versions: [],
      newest: 0,
      pinned: null,
      createdAt: this.iso(),
      lastChangedAt: this.iso(),
      lastChangedBy: by,
      opens: [],
    };
    this.pages.set(target.id, target);
    const version: Version = {
      version: target.newest + 1,
      files: upload.files,
      digest,
      bytes,
      publishedAt: this.iso(),
      publishedBy: by,
    };
    target.versions.push(version);
    target.newest = version.version;
    const deletedVersions: number[] = [];
    while (target.versions.length > this.limits.versionsKept) {
      const oldest = target.versions.find(
        (v) => v.version !== target.pinned && v.version !== target.newest
      )!;
      target.versions = target.versions.filter((v) => v !== oldest);
      deletedVersions.push(oldest.version);
    }
    this.touch(target, by);
    this.uploads.delete(upload.id);
    return { page: target, version, deletedVersions };
  }

  /** Every outside origin the HTML files of a list refer to. */
  outsideOrigins(accountId: string, files: api.PublishFile[]): string[] {
    const found = new Set<string>();
    for (const file of files.filter((f) => f.contentType.startsWith('text/html'))) {
      const text = new TextDecoder().decode(this.blobsOf(accountId).get(file.sha256));
      for (const m of text.matchAll(/(?:src|href|action)\s*=\s*["']?(https?:\/\/[^/"'\s>]+)/gi)) {
        found.add(new URL(m[1]!).origin);
      }
    }
    return [...found].sort();
  }

  /** A person's answer to a widening request. Returns a password it made. */
  decide(w: Widening, outcome: 'approved' | 'declined'): { password?: string } {
    w.decidedAt = this.iso();
    if (w.expiresAt <= this.now().getTime()) w.state = 'expired';
    else if (outcome === 'declined') w.state = 'declined';
    if (w.state !== 'pending') return {};
    const page = this.pages.get(w.pageId);
    try {
      if (!page) throw notFound();
      this.checkExpect(page, w.call.body.expect);
    } catch {
      w.state = 'page_changed';
      return {};
    }
    const { kind, body } = w.call;
    let made: { password?: string } = {};
    if (kind === 'ways') made = this.setWays(page, body as { password?: boolean; link?: boolean });
    if (kind === 'list_add') this.addEntry(page, body.add as api.PublishListEntry);
    if (kind === 'pin') page.pinned = body.version as number;
    if (kind === 'unpin') page.pinned = null;
    if (kind === 'new_password') made = { password: this.newPassword(page) };
    this.touch(page, 'approved by the owner');
    w.state = 'approved';
    return made.password ? { password: made.password } : {};
  }
}
