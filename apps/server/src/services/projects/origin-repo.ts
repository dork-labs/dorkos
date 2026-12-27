/**
 * `owner/name` from a GitHub remote URL (spec `flow-multiproject` §6.1).
 *
 * Flow maps `fleet.json`'s `owner/name` rules to project roots with it, so it
 * must only answer for a GitHub repository: a GitLab or self-hosted remote has
 * no `owner/name` that means the same thing, and answers null.
 *
 * @module services/projects/origin-repo
 */

/** One `owner` or `name` segment as GitHub allows it; `.` and `..` are not names. */
const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** `git@github.com:owner/name(.git)`, the form ssh remotes usually take. */
const SCP_REMOTE = /^[A-Za-z0-9._-]+@github\.com:([^/]+)\/([^/]+)\/?$/i;

/** `scheme://(sign-in@)host(:port)/owner/name(/)`, split as written. */
const URL_REMOTE = /^(https?|ssh|git):\/\/(?:([^@/]+)@)?([^@/]+)\/([^/]+)\/([^/]+)\/?$/i;

/** Sign-in details in an http(s) address, where `%40` and the like are normal. */
const HTTP_SIGN_IN = /^[A-Za-z0-9._~!$&'()*+,;=:%-]+$/;

/** The user name in an ssh or git address. */
const SSH_USER = /^[A-Za-z0-9._-]+$/;

/**
 * Parse a remote URL for its GitHub `owner/name`.
 *
 * Reads `https://github.com/owner/name(.git)` (sign-in details allowed),
 * `ssh://git@github.com(:port)/owner/name(.git)`, and
 * `git@github.com:owner/name(.git)`. Malformed addresses answer null: ones with
 * a query, a fragment, a backslash, inner whitespace, control characters, or
 * encoded characters outside http(s) sign-in details.
 *
 * @param remoteUrl - What `git remote get-url origin` printed.
 * @returns `owner/name`, or null for anything that is not a GitHub repository.
 */
export function parseOriginRepo(remoteUrl: string): string | null {
  const address = remoteUrl.trim();
  // Checked before parsing, because the parser drops tabs and newlines.
  if (/[\s\p{Cc}\\?#]/u.test(address)) return null;

  const scp = SCP_REMOTE.exec(address);
  if (scp) return repoName(scp[1], scp[2]);

  const parts = URL_REMOTE.exec(address);
  if (!parts || !URL.canParse(address)) return null;
  const [, scheme, signIn, host, owner, name] = parts;
  const signInShape = /^http/i.test(scheme!) ? HTTP_SIGN_IN : SSH_USER;
  if (signIn !== undefined && !signInShape.test(signIn)) return null;
  // The host has to read `github.com` both as written and as parsed.
  if (!/^github\.com(?::\d+)?$/i.test(host!)) return null;
  if (new URL(address).hostname.toLowerCase() !== 'github.com') return null;
  return repoName(owner, name);
}

/** `owner/name` from the two path segments, or null when either is not a name. */
function repoName(owner: string | undefined, segment: string | undefined): string | null {
  const name = segment?.replace(/\.git$/i, '');
  if (!owner || !name || !SEGMENT.test(owner) || !SEGMENT.test(name)) return null;
  return `${owner}/${name}`;
}
