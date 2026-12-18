/**
 * Field types the server's env schema (`env.ts`) builds on, kept apart so that
 * file stays short (DOR-5716).
 *
 * @module env-fields
 */
import { z } from 'zod';
/** Reusable Zod type for 'true'/'false' env flags → boolean. */
export const boolFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/**
 * {@link boolFlag} for a switch that is ON unless somebody sets it to 'false': a
 * safety default that an operator may still turn off. An empty value (`FLAG=`)
 * reads as unset, so on; anything else but the two words refuses the boot with
 * a message saying which two words it takes.
 */
export const boolFlagDefaultOn = z
  .preprocess(
    (v) => (v === undefined || v === '' ? 'true' : v),
    z.enum(['true', 'false'], { message: "use 'true' or 'false' (unset means 'true')" })
  )
  .transform((v) => v === 'true');

/**
 * Reusable Zod type for a 'true'/'false' env flag that keeps the difference
 * between "unset" and "explicitly false".
 *
 * {@link boolFlag} defaults an absent variable to `false`, which is right for a
 * plain feature switch: nobody asked for the feature, so it is off, and the two
 * spellings of "off" mean the same thing. It is wrong wherever the flag OVERRIDES
 * a stored preference, because there the two differ — "nobody said" has to let
 * the stored value decide, while "somebody said false" has to beat it. Reading
 * `undefined` as `false` is what silently stopped an enabled tunnel from coming
 * back after a restart (DOR-1738).
 */
export const optionalBoolFlag = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === 'true'));

/**
 * Normalize `value` into the docs origin DorkOS is willing to hand an agent, or
 * `null` when it is not one: the pointer is built by appending `/llms.txt` and
 * `/docs`, so the base has to be an `http:`/`https:` URL carrying no query, no
 * fragment, and no embedded credentials.
 *
 * It RETURNS the normalized string rather than a boolean, and that is the whole
 * design. A predicate plus a separate `.transform()` over the caller's raw input
 * validates one string and emits a different one, because the URL parser
 * silently drops ASCII tab, LF and CR while parsing. `"https://x.dev\n"` then
 * passes the check and still reaches the prompt with its newline, splitting the
 * pointer across two lines:
 *
 *     Documentation: https://x.dev
 *     /llms.txt
 *
 * Emitting `parsed.href` closes that off by construction: whitespace cannot
 * survive URL serialization, so the value that was checked is the value that
 * ships.
 *
 * The three rejections that a URL parse alone will not give us:
 *
 * - Scheme. `new URL('localhost:6244')` succeeds, reading `localhost:` as the
 *   SCHEME. That is the likeliest typo here, and it yields the pointer
 *   `localhost:6244/llms.txt`. `file:///etc`, `javascript:` and `mailto:` parse
 *   just as happily. Same class of guard as `isSafeGitUrl` in
 *   `packages/marketplace/src/marketplace-json-schema.ts`.
 * - Query and fragment, tested against the RAW string on purpose. A bare marker
 *   normalizes to `''` on the parsed URL (`parsed.search` for `https://x.dev?`
 *   is `''`) while the serializer still re-emits it — `new URL('https://x.dev?').href`
 *   is `'https://x.dev/?'` — so reading the parsed value would wave through
 *   `https://x.dev?/llms.txt`. The `#` case is worse than a broken path: the
 *   fragment swallows the appended segment, so the pointer quietly fetches the
 *   site root instead of failing.
 * - Embedded credentials, REFUSED rather than stripped. Userinfo is the only
 *   thing `href` preserves that `origin + pathname` would drop, and here that is
 *   a liability: this string is interpolated into `<dorkos_context>`, which goes
 *   to the model provider on every turn, and an agent can read its own context
 *   and re-emit it into a message, a file write, or a Relay send. A docs base
 *   has no legitimate use for HTTP Basic — public docs need none, and an internal
 *   mirror belongs behind the network layer. Stripping them silently would be
 *   worse than refusing: whoever set the value would believe auth was configured
 *   when it was not.
 */
export function parseDocsBaseUrl(value: string): string | null {
  if (/[?#]/.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  // Trailing slashes go here so `https://x.dev/` cannot produce `//llms.txt`;
  // `href` always carries at least the root `/`.
  return parsed.href.replace(/\/+$/, '');
}

/** Failure message for {@link parseDocsBaseUrl}. */
export const DOCS_BASE_URL_MESSAGE =
  'must be an http:// or https:// URL with no query string, fragment, or embedded username/password';
