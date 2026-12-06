/**
 * The name this computer goes by on a DorkOS account (DOR-4991).
 *
 * A computer's host name often carries its owner's own name, so it is never
 * the name an account sees. The person picks one when they link, starting
 * from a plain default for the kind of computer it is ("Mac 4F2"), and that
 * one name is all that leaves the machine. Shared so the app's link form and
 * the server's fallback (a link started with no name, or `dorkos cloud login`)
 * make the same default.
 *
 * @module shared/device-name
 */

/** The longest device name kept; anything past it is cut. */
export const DEVICE_NAME_MAX_LENGTH = 64;

/** Hex digits in the default name's suffix, so two Macs on one account differ. */
const SUFFIX_LENGTH = 3;

/**
 * The plain word for a kind of computer.
 *
 * @param platform - A Node `process.platform` (`darwin`), or the app's
 *   platform-arch form (`darwin-arm64`).
 * @returns `Mac`, `Windows PC`, `Linux`, or `Computer` for anything else.
 */
export function deviceKindLabel(platform: string): string {
  const os = platform.split('-')[0];
  if (os === 'darwin') return 'Mac';
  if (os === 'win32') return 'Windows PC';
  if (os === 'linux') return 'Linux';
  return 'Computer';
}

/** Three random uppercase hex digits, e.g. `4F2`. */
export function randomDeviceSuffix(): string {
  const bytes = new Uint8Array(2);
  globalThis.crypto.getRandomValues(bytes);
  const value = ((bytes[0] << 8) | bytes[1]) & 0xfff;
  return value.toString(16).toUpperCase().padStart(SUFFIX_LENGTH, '0');
}

/**
 * The default name for a computer: its kind and a short random suffix.
 *
 * @param platform - The computer's platform (see {@link deviceKindLabel}).
 * @param suffix - The suffix to use; a fresh random one when omitted.
 * @returns A name like `Mac 4F2`, `Windows PC 0A9` or `Linux C31`.
 */
export function defaultDeviceName(platform: string, suffix = randomDeviceSuffix()): string {
  return `${deviceKindLabel(platform)} ${suffix}`;
}

/**
 * Tidy a name a person typed: control characters made spaces, invisible
 * formatting characters (zero-width, bidi) dropped, runs of whitespace made one
 * space, trimmed, and cut to {@link DEVICE_NAME_MAX_LENGTH} characters, counted
 * so an emoji is never split.
 *
 * @param input - The name as typed, or nothing.
 * @returns The tidy name, or `null` when nothing is left of it.
 */
export function normalizeDeviceName(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null;
  const tidy = input
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(tidy).slice(0, DEVICE_NAME_MAX_LENGTH).join('').trim();
  return cut.length > 0 ? cut : null;
}

/** Where the name a link sends can come from, besides the default. */
export interface LinkNameSources {
  /** The name the person chose for this link, if any. */
  name?: string | null;
  /** The name this computer was last linked under, if one is kept. */
  storedName?: string | null;
  /**
   * Whether a person chose the kept name (in Settings or with `--name`). A kept
   * name nobody chose may be a host name an older version linked under.
   */
  storedNameChosen?: boolean;
}

/** The name a link sends, and whether a person chose it. */
export interface LinkName {
  /** What the account will call this computer. */
  name: string;
  /** Whether a person chose `name`, so a later link may keep it. */
  nameChosen: boolean;
}

/** A default name as {@link defaultDeviceName} makes it, e.g. `Mac 4F2`. */
const DEFAULT_NAME_PATTERN = new RegExp(
  `^(Mac|Windows PC|Linux|Computer) [0-9A-F]{${SUFFIX_LENGTH}}$`
);

/**
 * Whether a name is one {@link defaultDeviceName} makes. A host name never
 * has a space in it, so a default is never a host name.
 *
 * @param name - The name to check.
 */
export function isDefaultDeviceName(name: string): boolean {
  return DEFAULT_NAME_PATTERN.test(name);
}

/**
 * A host name's forms a person might see, folded for comparison: lower case,
 * `-`, `_`, spaces and apostrophes dropped (`Sam's MacBook Pro` and
 * `sams-macbook-pro` read alike), and a trailing `-2` dropped, as a computer
 * adds when its name is taken. Whole, without `.local`, and the first label.
 */
function hostNameForms(name: string): string[] {
  const whole = name.trim().toLowerCase();
  const local = whole.replace(/\.local$/, '');
  const fold = (form: string) => form.replace(/[-_ ]\d+$/, '').replace(/[-_ '\u2019]/g, '');
  return [whole, local, local.split('.')[0] ?? local].map(fold);
}

/**
 * Whether a name is this computer's own host name in one of the forms it
 * takes (see {@link hostNameForms}). Older versions linked under the host
 * name, which often carries its owner's name.
 *
 * @param name - The name to check.
 * @param hostName - This computer's host name, read locally and never sent.
 */
export function isHostDerivedName(name: string, hostName: string): boolean {
  if (!hostName.trim()) return false;
  const host = new Set(hostNameForms(hostName));
  return hostNameForms(name).some((form) => form.length > 0 && host.has(form));
}

/**
 * The name a link sends: the one the person chose; else the name this
 * computer was last linked under, so linking again never renames it, when a
 * person chose that name or it is a plain default; else `defaultName`. A kept
 * name nobody chose under this rule, or one that reads as the host name, is
 * never reused: older versions kept the host name there.
 *
 * @param sources - The chosen name and the kept one.
 * @param hostName - This computer's host name, only to compare against.
 * @param defaultName - The default to use, e.g. from {@link defaultDeviceName}.
 */
export function pickLinkName(
  sources: LinkNameSources,
  hostName: string,
  defaultName: string
): LinkName {
  const chosen = normalizeDeviceName(sources.name);
  if (chosen) return { name: chosen, nameChosen: true };
  const stored = normalizeDeviceName(sources.storedName);
  const keep = stored && (sources.storedNameChosen === true || isDefaultDeviceName(stored));
  if (keep && !isHostDerivedName(stored, hostName)) {
    return { name: stored, nameChosen: sources.storedNameChosen === true };
  }
  return { name: defaultName, nameChosen: false };
}
