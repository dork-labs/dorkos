/**
 * What the event content filter treats as a secret: key names, and values
 * that look like a credential whatever key they sit under. A false drop is
 * fine; a kept secret is not.
 */

/**
 * Words that mark a key as holding a secret. A key containing one, after
 * lowercasing and dropping everything but letters and digits, is dropped with
 * everything under it: a payload secret is never stored, even encrypted.
 */
const SECRET_KEY_WORDS = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'accesskey',
  'signingkey',
  'authorization',
  'authcode',
  'oauth',
  'cookie',
  'session',
  'signature',
  'privatekey',
  'credential',
  'bearer',
  'jwt',
  'totp',
  'hotp',
  'otpauth',
  'otpcode',
  'otpvalue',
  'smsotp',
  'mfaotp',
  'emailotp',
  'passcode',
  'pincode',
  'verificationcode',
];
/**
 * Words that mark a secret only as a whole word of the key, since inside
 * another word they mean something else: `auth` drops `X-Auth` and
 * `authHeader`, never `author`; `key` drops `X-Goog-Key`, never `keyword`;
 * `code` never `zipcode`; `pin` never `shipping`; `otp` drops `userOtp`,
 * never `rootPath` or `footprint`.
 */
const SECRET_WHOLE_WORDS = ['auth', 'key', 'code', 'pin', 'sig', 'otp'];

/**
 * Full dotted paths, from the payload's root, whose key name looks like a
 * secret but is not one: a Linear or Jira issue's `key` is its public id
 * (`ENG-123`), and `country_code` is a two-letter country. Only the exact path
 * counts, never a suffix (`fields.issue.key` stays dropped). The exemption
 * skips the key-name rule only: a kept value still runs through
 * {@link redactSecrets}, and only a string or a number is kept.
 */
const SAFE_KEY_PATHS: ReadonlySet<string> = new Set(['issue.key', 'country_code']);

/**
 * Whether `value` at the full dotted `path` may skip the key-name rule
 * ({@link SAFE_KEY_PATHS}): an exact path holding a string or a number.
 *
 * @param path - The full dotted path from the payload's root.
 * @param value - The value at that path.
 */
export function isSafeKeyPath(path: string, value: unknown): boolean {
  return (
    SAFE_KEY_PATHS.has(path) &&
    (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))
  );
}

/** What a redacted value, or the redacted part of one, becomes. */
const REDACTED = '[redacted]';

/**
 * Whether `key` looks like it names a secret (`access_token`, `X-Api-Key`,
 * `refreshToken`, `aws_access_key_id`).
 */
export function isSecretKey(key: string): boolean {
  const folded = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SECRET_KEY_WORDS.some((word) => folded.includes(word))) return true;
  // Words split at separators, at a lower-to-upper case change, and where a
  // run of capitals meets a capitalized word (`OTPCode` is `OTP Code`).
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.some((word) => SECRET_WHOLE_WORDS.includes(word));
}

/** The keys that hold a header's name, and its value, in object-style pairs. */
const PAIR_NAME_KEYS = ['name', 'key', 'header'];
const PAIR_VALUE_KEY = 'value';

/**
 * Whether `node` is a header-style pair naming a secret: `['X-Api-Key', v]`,
 * or `{ name: 'Authorization', value: v }` with `name`, `key` or `header` in
 * any case. Its own keys (`0`, `name`) say nothing, so the name inside decides.
 */
export function isSecretPair(node: object): boolean {
  if (Array.isArray(node))
    return node.length === 2 && typeof node[0] === 'string' && isSecretKey(node[0]);
  const entries = Object.entries(node).map(([key, value]) => [key.toLowerCase(), value]);
  if (!entries.some(([key]) => key === PAIR_VALUE_KEY)) return false;
  return entries.some(
    ([key, value]) =>
      PAIR_NAME_KEYS.includes(key as string) && typeof value === 'string' && isSecretKey(value)
  );
}

/**
 * The rest of a line after an `Authorization:` label, whatever scheme follows.
 * Runs first, so the scheme rule below never sees what it already took.
 */
const AUTH_LINE = /\b((?:proxy-)?authorization\s*[:=]\s*)[^\r\n]+/gi;
/** A `Bearer` or `Basic` credential anywhere in a value. */
const SCHEME_CREDENTIAL = /\b(bearer|basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
/** What a credential has and a word does not: a digit or a symbol. */
const TOKEN_MARK = /[0-9._~+/=-]/;
/** A run of the characters a token is made of; each run is read once, so the scan stays linear. */
const TOKEN_RUN = /[A-Za-z0-9_.-]+/g;
/** Where a JSON Web Token can start: an encoded `{"` that does not sit inside a word. */
const JWT_START = /(?<![A-Za-z])eyJ/;
/** An AWS access key id, even when glued to a word by `_`. */
const AWS_KEY = /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g;
/**
 * One `name=value` parameter: at the start, or after a URL or form separator
 * or a space. So a web address, a custom-scheme address, a bare `/cb?code=`
 * path and a form-encoded reply are all read the same way.
 */
const PARAM = /(^|[?&#;\s])([^=&#;?\s]+)=([^&#;?\s]*)/g;

/**
 * `run` with a JSON Web Token in it redacted: base64url parts joined by dots,
 * the first starting with `eyJ`. Split on the dots rather than matched by one
 * pattern, which would backtrack on a long run.
 */
function redactJwtRun(run: string): string {
  const parts = run.split('.');
  for (let i = 0; i + 2 < parts.length; i += 1) {
    const at = parts[i].search(JWT_START);
    if (at < 0 || parts[i].length === at + 3 || !parts[i + 1]) continue;
    return [...parts.slice(0, i), parts[i].slice(0, at)].join('.') + REDACTED;
  }
  return run;
}

/** `raw` URL-decoded once, or as is when it does not decode. */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

/**
 * `text` with the value of every secret-named parameter redacted. A value
 * that, decoded, holds a parameter like that (an address passed inside an
 * address) is redacted whole.
 */
function redactParams(text: string, { nested }: { nested: boolean }): string {
  return text.replace(PARAM, (whole, sep: string, name: string, value: string) => {
    if (isSecretKey(decoded(name))) return `${sep}${name}=${REDACTED}`;
    if (nested || !value.includes('%')) return whole;
    const inner = decoded(value);
    return redactParams(inner, { nested: true }) === inner ? whole : `${sep}${name}=${REDACTED}`;
  });
}

/**
 * `value` with every credential-shaped part redacted: the rest of an
 * `Authorization:` line, a `Bearer` or `Basic` credential, each secret-named
 * `name=value` parameter, a JWT and an AWS key id.
 */
export function redactSecrets(value: string): string {
  return redactParams(
    value
      .replace(AUTH_LINE, `$1${REDACTED}`)
      .replace(SCHEME_CREDENTIAL, (whole, scheme: string, space: string, token: string) =>
        TOKEN_MARK.test(token) ? `${scheme}${space}${REDACTED}` : whole
      ),
    { nested: false }
  )
    .replace(TOKEN_RUN, redactJwtRun)
    .replace(AWS_KEY, REDACTED);
}
