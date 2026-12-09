/**
 * The content check a copy asks of every file it read (spec `publish-and-share`
 * §5.2, Security's note 5): does it hold what looks like a pasted key. A file
 * that does is left out as `secret_content`.
 *
 * Only a yes or a no comes back. The matched text is never returned, logged or
 * put in an error, so nothing about the key leaves this module.
 *
 * Every pattern is a fixed prefix and a bounded character class, so a scan is
 * linear in the file's size.
 *
 * @module services/publishing-copy/content-scan
 */

/** The shapes of pasted keys, each a fixed prefix the vendor documents. */
const KEY_PATTERNS: readonly RegExp[] = [
  // A PEM private key of any kind: RSA, EC, DSA, OpenSSH, PKCS#8, encrypted, PGP.
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  // An AWS access key id: a long-term or temporary key prefix and 16 more.
  /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/,
  // A GitHub token: personal, OAuth, app server and app user tokens.
  /\bgh[opsu]_[A-Za-z0-9]{36,}/,
  // A GitHub fine-grained personal access token.
  /\bgithub_pat_[A-Za-z0-9_]{22,}/,
  // An Anthropic API key.
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  // A Slack token: bot, user, app, refresh and legacy kinds.
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
];

/**
 * Whether these bytes hold what looks like a key. Read as Latin-1, so every
 * byte is one character and an ASCII key matches wherever it sits, also in a
 * file that is not UTF-8.
 *
 * @param bytes - The file's bytes, as read.
 */
export function holdsKeyLikeText(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  return KEY_PATTERNS.some((pattern) => pattern.test(text));
}
