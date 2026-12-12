/**
 * The site half of the install ref (DOR-2862): a short anonymous tag added to
 * the install command a visitor copies. The same token rides as a plain event
 * property on the site's `hero_install_copy` and the app's
 * `first_run_completed`, so a query can join the two. It never creates an
 * alias or merges PostHog persons.
 *
 * The ref is minted fresh for each copy and stored nowhere on the site: it lives
 * only in the copied command, the visitor's own `hero_install_copy` event, and
 * (once the CLI runs) the install's data folder. It is only ever minted for a
 * visitor who allows analytics cookies (see `prepareInstallCopy` in
 * `lib/analytics.ts`); a cookieless, declined, Do Not Track or Global Privacy
 * Control visitor copies the plain command.
 *
 * Wire form, mirrored by `@dorkos/shared/install-ref` (this copy mints refs in
 * the browser; the app reads them): `<token>[.<utm_source>[.<utm_campaign>]]`,
 * where the token is 12 random lowercase base-36 characters. The events ingest
 * checks `first_run_completed` against the shared telemetry registry instead.
 *
 * Only the curl one-liner and `npx` can carry it, because only they run code
 * that can record it. `npm install -g dorkos` and the desktop downloads cannot:
 * npm runs no DorkOS code at install time, and a downloaded app has no way to
 * receive anything from the page that linked to it.
 *
 * Pure and dependency-free so the browser can import it.
 *
 * @module lib/telemetry/install-ref
 */

/**
 * The random part of a ref: 12 lowercase base-36 characters.
 *
 * @internal Exported for testing.
 */
export const INSTALL_REF_TOKEN_PATTERN = /^[a-z0-9]{12}$/;

/** A campaign tag carried by a ref: short, and only plain characters. */
const INSTALL_REF_UTM_PATTERN = /^[a-z0-9_-]{1,32}$/;

const TOKEN_LENGTH = 12;
const UTM_MAX_LENGTH = 32;
const BASE36 = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** The visitor's first-touch campaign tags, as read from the landing URL. */
export interface FirstTouchUtm {
  source?: string | null;
  campaign?: string | null;
}

/**
 * Mint a fresh random token.
 *
 * @param fillRandom - Random source (tests). Defaults to `crypto.getRandomValues`.
 */
export function createInstallRefToken(
  fillRandom: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)
): string {
  const bytes = fillRandom(new Uint8Array(TOKEN_LENGTH));
  return Array.from(bytes, (byte) => BASE36[byte % BASE36.length]).join('');
}

/** A campaign value that looks like it names a person: an email, or a long id. */
const PERSONAL_UTM = /@|[0-9a-f]{16,}|[0-9]{8,}/i;

/**
 * Fold a campaign tag into the ref's plain character set: lowercase, anything
 * else becomes `-`, capped at 32 characters. Empty in, `undefined` out. A value
 * that could name a person (an `@`, 16+ hex characters, or 8+ digits, the shape
 * of an email or a per-recipient id in a mailing link) is dropped, not folded.
 *
 * @param value - A raw `utm_*` value.
 */
export function sanitizeUtm(value: string | null | undefined): string | undefined {
  if (!value || PERSONAL_UTM.test(value)) return undefined;
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .slice(0, UTM_MAX_LENGTH);
  return INSTALL_REF_UTM_PATTERN.test(cleaned) ? cleaned : undefined;
}

/**
 * Build the wire form from a token and the first-touch tags.
 *
 * @param token - The ref's random token.
 * @param utm - First-touch `utm_source` / `utm_campaign`, if any.
 */
export function formatInstallRef(token: string, utm: FirstTouchUtm = {}): string {
  const source = sanitizeUtm(utm.source) ?? '';
  const campaign = sanitizeUtm(utm.campaign) ?? '';
  if (campaign) return `${token}.${source}.${campaign}`;
  if (source) return `${token}.${source}`;
  return token;
}

/**
 * Add a ref to an install command, or return `null` when the command has no
 * way to carry one (see the module doc).
 *
 * - `curl -fsSL https://dorkos.ai/install | bash` → `... | bash -s -- --ref=<ref>`
 * - `npx dorkos@latest` → `npx dorkos@latest --ref=<ref>`
 *
 * @param command - The install command as shown on the page.
 * @param ref - The ref in wire form.
 */
export function withInstallRef(command: string, ref: string): string | null {
  if (/\|\s*bash$/.test(command)) return `${command} -s -- --ref=${ref}`;
  if (/^npx dorkos(@\S+)?$/.test(command)) return `${command} --ref=${ref}`;
  return null;
}
