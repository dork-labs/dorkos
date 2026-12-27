/**
 * Template download service with git primary and giget fallback.
 *
 * Tries `git clone --depth 1` first for speed and auth support, then
 * falls back to giget (tarball download) with a 30-second timeout.
 * Parses clone progress from git stderr for real-time feedback.
 *
 * {@link downloadTemplate} is the workspace-template flow behind
 * `POST /api/agents`. Its `source` is free-form, so it asks
 * {@link isSupportedTemplateSource} before either strategy runs (DOR-1825).
 * The marketplace fetches packages itself (`services/marketplace/lib/git/git-tree.ts`)
 * and confines its addresses with `services/marketplace/sources/source-url-policy.ts`,
 * whose accepted set is deliberately different (it fetches from `ssh://`; this
 * file cannot), so the two doors stay two doors rather than one shared
 * predicate applied twice.
 *
 * Both share one credential rule, and it is not about addresses but
 * about what travels to them: the operator's GitHub token goes to GitHub and
 * nowhere else (DOR-1833). There are exactly three places anything is ever
 * attached, and each guards itself, because each can be reached without the
 * others:
 *
 * - the `x-access-token@` URL rewrite, {@link withGitHubToken}, gated on
 *   {@link isGitHubCredentialHost} — the host `git` is about to reach. Used by
 *   {@link execGitClone}, and by the marketplace's package fetch on git
 *   older than 2.31.
 * - {@link gitHubAuthConfig}, the header the marketplace's package fetch hands
 *   git through its environment on git 2.31 and later, gated on the same
 *   predicate.
 * - the `auth` option handed to giget, gated on the stricter
 *   {@link gigetTarballHostIsGitHub} — because giget sends the token to a
 *   tarball URL that, for every source but the `github:` shorthand, the remote
 *   gets to choose.
 *
 * @module services/core/agent-templates/template-downloader
 */
import { spawn, execSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { isSafeGitUrl } from '@dorkos/marketplace';
import { logger } from '../../../lib/logger.js';
import { freshGitFolder, hardenedGitEnv, internalGitArgs } from '../../../lib/git-safety.js';
import { env } from '../../../env.js';
import { childEnvironment } from '@dorkos/shared/child-environment';

/** Progress callback invoked during git clone. */
export type ProgressCallback = (percent: number, phase: string) => void;

/** Classifiable error types for template download failures. */
export type TemplateErrorCode =
  | 'TIMEOUT'
  | 'NOT_FOUND'
  | 'AUTH_ERROR'
  | 'DISK_FULL'
  | 'DIRECTORY_EXISTS'
  | 'NETWORK_ERROR'
  | 'UNSUPPORTED_SOURCE'
  | 'UNKNOWN';

/** Error thrown when template download fails with a classified reason. */
export class TemplateDownloadError extends Error {
  constructor(
    message: string,
    public readonly code: TemplateErrorCode,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = 'TemplateDownloadError';
  }
}

const GIGET_TIMEOUT_MS = 30_000;

/**
 * Wall-clock cap on a single `git clone`. Generous enough for large real
 * repositories, but bounded so a hung transport (or a credential prompt that
 * `GIT_TERMINAL_PROMPT=0` did not already prevent) cannot stall the install
 * pipeline indefinitely. Node kills the process with `SIGTERM` on expiry.
 */
const GIT_CLONE_TIMEOUT_MS = 120_000;

/**
 * Redact auth tokens from error messages to prevent credential leaks.
 *
 * Replaces `x-access-token:<token>@` patterns with `x-access-token:[REDACTED]@`
 * in git clone stderr output and error messages.
 *
 * @param message - Raw error message that may contain embedded tokens
 * @returns Sanitized message with tokens replaced
 */
export function redactAuthTokens(message: string): string {
  return message.replace(/x-access-token:[^@]+@/g, 'x-access-token:[REDACTED]@');
}

/**
 * Resolve a shorthand source to a full git URL.
 *
 * Supports `github:org/repo`, `gitlab:org/repo`, `bitbucket:org/repo`,
 * and passes through URLs that already start with `https://` or `git@`.
 *
 * @param source - Template source (e.g. `github:org/repo`)
 * @returns Full git clone URL
 */
export function resolveGitUrl(source: string): string {
  const providers: Record<string, string> = {
    github: 'https://github.com',
    gitlab: 'https://gitlab.com',
    bitbucket: 'https://bitbucket.org',
  };

  for (const [prefix, base] of Object.entries(providers)) {
    if (source.startsWith(`${prefix}:`)) {
      const repo = source.slice(prefix.length + 1);
      return `${base}/${repo}.git`;
    }
  }

  // Already a full URL
  if (source.startsWith('https://') || source.startsWith('git@')) {
    return source;
  }

  // Default to GitHub
  return `https://github.com/${source}.git`;
}

/**
 * A repo path in the shorthand forms {@link resolveGitUrl} expands: `owner/repo`,
 * optionally with further segments for a subdirectory. The first character is
 * deliberately narrow — a leading `.` or `-` would be read as a relative path by
 * giget's git provider, or as a flag by `git`.
 */
const TEMPLATE_REPO_PATH_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+$/;

/** Matches the `github:` / `gitlab:` / `bitbucket:` shorthand prefix. */
const TEMPLATE_SHORTHAND_RE = /^(?:github|gitlab|bitbucket):(.+)$/;

/**
 * A branch, tag or SHA in a template source's `#ref` suffix.
 *
 * Narrow on purpose at both ends of the ref's journey. It becomes a path
 * segment in giget's provider URLs (`…/repos/<repo>/tarball/<ref>`), so `..` is
 * refused separately below; and it becomes the value of `--branch` in giget's
 * git provider, so a leading `-`, whitespace or a null byte is refused here.
 */
const TEMPLATE_REF_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

/**
 * What a person is told when the template address they gave is not one DorkOS
 * can download from. Names every form that works, because a refusal that does
 * not is a dead end.
 */
export const UNSUPPORTED_TEMPLATE_SOURCE_MESSAGE =
  "That template address isn't one DorkOS can download from. Use an https:// or git@host:path " +
  'address for a git repository, a github:, gitlab: or bitbucket: shorthand (add #branch to pin ' +
  'a version), or an owner/repo name.';

/** True when `value` is a repo path a shorthand or bare source may carry. */
function isTemplateRepoPath(value: string): boolean {
  return !value.includes('..') && TEMPLATE_REPO_PATH_RE.test(value);
}

/**
 * True when `source` is a template address {@link downloadTemplate} will act on.
 *
 * The template source is the one string in agent creation that nobody validated
 * on the way in: `POST /api/agents` declares it `z.string().optional()`,
 * and a person types it into the New Agent gallery, passes it to `dorkos agent
 * create --template`, or gets it from a marketplace agent listing whose own
 * `source` string becomes it. It then reached two git-cloning strategies
 * unchecked (DOR-1825). Same shape as the marketplace's own address policy in
 * `services/marketplace/sources/source-url-policy.ts`, asked at the other git-cloning
 * surface so the two answers cannot drift.
 *
 * What this predicate does and does not buy is worth stating exactly, because
 * the two strategies see different strings. {@link execGitClone} only ever sees
 * {@link resolveGitUrl}'s output, which prefixes anything unrecognised with
 * `https://github.com/` and so already neutralises most of it. The giget
 * fallback receives the RAW source and dispatches on its scheme, which is where
 * this check earns its place: its git provider spawns `git clone` without the
 * `GIT_ALLOW_PROTOCOL` confinement {@link hardenedGitEnv} gives ours, so a
 * `foo+git::` address arrives there as a `foo::` transport, and a `git://` one
 * arrives as a LOCAL path (giget strips the scheme, and `//host/x` resolves
 * against the cwd). **It narrows the transport set, and that is all it does.**
 * It is not what keeps the operator's credential off a stranger's host, and
 * never could be: an `https://` address is accepted here by design, so an
 * allowlist that must permit arbitrary hosts cannot decide what may be sent to
 * one. That is decided at each attachment point instead —
 * {@link isGitHubCredentialHost} for {@link execGitClone}'s URL rewrite,
 * {@link gigetTarballHostIsGitHub} for giget's `auth` option (DOR-1833).
 *
 * The accepted set is NARROWER than {@link isSafeGitUrl} in two deliberate
 * ways: `ssh://` and `git://` are refused, and neither has ever been downloadable
 * here. `resolveGitUrl` passes through only `https://` and `git@host:path`, so
 * the primary strategy turns both into a `https://github.com/<the whole
 * string>.git` that cannot resolve — and the fallback saves neither, because
 * giget has no `ssh` provider (the address falls through to a registry lookup
 * that 404s) while its `git` provider reads `git://host/x` as that local path.
 * Accepting either would accept an address that then fails. The marketplace's
 * install door allows `ssh://` because it genuinely clones from it; this one
 * does not.
 *
 * @param source - The template address a person supplied.
 * @returns `true` when DorkOS will try to download from it.
 */
export function isSupportedTemplateSource(source: string): boolean {
  // The `#ref` suffix is a template's own notation, not part of the address, so
  // the two are checked apart.
  const [address = '', ref, ...extra] = source.split('#');
  if (extra.length > 0) {
    return false;
  }
  if (ref !== undefined && !(TEMPLATE_REF_RE.test(ref) && !ref.includes('..'))) {
    return false;
  }

  if (address.startsWith('https://') || address.startsWith('git@')) {
    return isSafeGitUrl(address);
  }

  const shorthand = TEMPLATE_SHORTHAND_RE.exec(address);
  if (!shorthand) {
    // A bare `owner/repo` carries no `#ref`: giget routes a bare source to its
    // template REGISTRY rather than to a provider, so `owner/repo#dev` has
    // never resolved to anything.
    return ref === undefined && isTemplateRepoPath(address);
  }
  return isTemplateRepoPath(shorthand[1]);
}

/**
 * Refuse a template address DorkOS will not download from, logging the address
 * on the way out.
 *
 * The decision lives in {@link isSupportedTemplateSource}; the logging lives
 * here because the person-facing message deliberately omits the address, and
 * this warning is what answers "which one did it refuse?".
 *
 * @param source - The template address to check.
 * @throws {TemplateDownloadError} With code `UNSUPPORTED_SOURCE` when the
 *   address is not one {@link isSupportedTemplateSource} accepts.
 */
function assertSupportedTemplateSource(source: string): void {
  if (isSupportedTemplateSource(source)) {
    return;
  }
  logger.warn('Refused an unsupported template source', { source });
  throw new TemplateDownloadError(UNSUPPORTED_TEMPLATE_SOURCE_MESSAGE, 'UNSUPPORTED_SOURCE');
}

/**
 * Resolve git authentication token.
 *
 * Checks `GITHUB_TOKEN` env var first, then falls back to `gh auth token` CLI.
 * Returns undefined if neither is available.
 *
 * @returns Auth token or undefined
 */
export function resolveGitAuth(): string | undefined {
  if (env.GITHUB_TOKEN) {
    return env.GITHUB_TOKEN;
  }

  // gh runs in a folder DorkOS just made, never the server's own.
  const fresh = freshGitFolder();
  try {
    const token = execSync('gh auth token', {
      cwd: fresh.cwd,
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...childEnvironment('git-fetch'), ...fresh.env },
    }).trim();
    return token || undefined;
  } catch {
    return undefined;
  } finally {
    fresh.dispose();
  }
}

/**
 * The hosts {@link resolveGitAuth}'s token belongs to.
 *
 * Every entry is a GitHub host this server can genuinely be asked to clone
 * from: `github.com` is what {@link resolveGitUrl} emits for every shorthand
 * and for a bare `owner/repo`, and what `@dorkos/marketplace` builds for a
 * `github` package source; `www.github.com` and `gist.github.com` are the only
 * other GitHub hosts a person's own `https://` address can name that `git
 * clone` reaches. Nothing else belongs here — `gitlab.com`, a self-hosted
 * Gitea, a marketplace `url` source pointing at Azure DevOps are all somebody
 * else's host, and a GitHub token is not theirs to receive.
 *
 * There is no GitHub Enterprise entry because DorkOS has no setting that names
 * an enterprise host. Add the setting first; then this set reads from it.
 */
const GITHUB_CREDENTIAL_HOSTS = new Set(['github.com', 'www.github.com', 'gist.github.com']);

/**
 * True when `url` names a host the operator's GitHub token may be sent to.
 *
 * A credential belongs to the host that issued it. Before DOR-1833 both
 * download strategies attached the operator's `GITHUB_TOKEN` (or their `gh auth
 * token`) to whatever host the address named — so a marketplace package or a
 * workspace template pointing at `https://evil.example.com/x.git` collected a
 * live GitHub credential. This predicate is what {@link execGitClone} asks
 * before rewriting a URL. It is deliberately NOT what the giget path asks —
 * see {@link gigetTarballHostIsGitHub} for why a github.com address is not
 * enough there.
 *
 * The comparison is an exact lookup of the parsed host in
 * {@link GITHUB_CREDENTIAL_HOSTS}, never a substring or prefix test:
 * `github.com.evil.com` and `notgithub.com` are different hosts and must fail.
 * WHATWG `URL` lower-cases the host and punycodes non-ASCII labels on the way
 * in, so `https://GITHUB.COM/...` matches while a Cyrillic-homoglyph
 * `github.com` becomes `xn--…` and does not.
 *
 * Three further refusals, each narrow and deliberate:
 *
 * - Only `https:`. `git@host:path` and `ssh://` carry no place to put a token,
 *   and `http://` would put it on the wire in clear text.
 * - Only the default port. `URL` normalises an explicit `:443` away, so any
 *   port left over is a non-standard one; GitHub serves nothing there, and
 *   `github.com:8443` reaching a listener is not a case worth crediting.
 * - No address that already carries userinfo. It brought its own credential,
 *   and the rewrite in {@link execGitClone} would append a second one.
 *
 * @param url - A clone or download address.
 * @returns `true` when the GitHub token may travel with a request to it.
 */
export function isGitHubCredentialHost(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.port !== '') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;

  return GITHUB_CREDENTIAL_HOSTS.has(parsed.hostname);
}

/**
 * `url` with the operator's GitHub token embedded as `x-access-token` when,
 * and only when, `url` is a GitHub host ({@link isGitHubCredentialHost});
 * otherwise `url` unchanged.
 *
 * {@link execGitClone} always authenticates this way; the marketplace's
 * package fetch does only on git older than 2.31, which cannot read
 * {@link gitHubAuthConfig}'s header from the environment. The result carries
 * a live credential: never log it, and run anything git prints through
 * {@link redactAuthTokens}.
 *
 * @param url - The clone or fetch address.
 * @param auth - The token, from {@link resolveGitAuth}; `undefined` sends none.
 * @returns The address to hand to `git`.
 */
export function withGitHubToken(url: string, auth: string | undefined): string {
  // Two questions, both needed. `isGitHubCredentialHost` is the semantic one —
  // may this token go to this host at all. The literal `https://` prefix is the
  // mechanical one: the rewrite below is a string replace, and an address
  // spelled `HTTPS://` would pass the first question while the replace matched
  // nothing, leaving a clone that only looks authenticated.
  return auth && url.startsWith('https://') && isGitHubCredentialHost(url)
    ? url.replace('https://', `https://x-access-token:${auth}@`)
    : url;
}

/**
 * The git config that authenticates a request to `url` with the operator's
 * GitHub token — `http.<origin>/.extraHeader` set to an `Authorization: Basic`
 * header, the form GitHub documents for `x-access-token` — or `undefined` when
 * `url` is not a GitHub host ({@link isGitHubCredentialHost}) or there is no
 * token.
 *
 * The marketplace's package fetch hands this to git through the environment
 * (`GIT_CONFIG_COUNT`, read by git 2.31 and later; older git gets
 * {@link withGitHubToken} instead), so the token is on no command line (`ps`
 * shows every process's argv) and in no `.git/config`. The key is scoped to the URL's own
 * origin, so git sends the header to that origin and nowhere else, redirects
 * included.
 *
 * @param url - The fetch address.
 * @param auth - The token, from {@link resolveGitAuth}; `undefined` sends none.
 * @returns The config key and value, or `undefined`.
 */
export function gitHubAuthConfig(
  url: string,
  auth: string | undefined
): { key: string; value: string } | undefined {
  if (!auth || !isGitHubCredentialHost(url)) return undefined;
  const { origin } = new URL(url);
  const basic = Buffer.from(`x-access-token:${auth}`).toString('base64');
  return { key: `http.${origin}/.extraHeader`, value: `Authorization: Basic ${basic}` };
}

/**
 * True when the tarball giget downloads for `source` is fetched from a GitHub
 * URL that **giget itself constructs**, and so may carry the operator's token.
 *
 * That is a stricter question than "does this address name github.com", and the
 * difference is the whole rule. giget resolves a source to a template
 * descriptor and then fetches `descriptor.tar` with the `Authorization: Bearer`
 * header — so what matters is not the host of the address a person supplied but
 * the host of the tarball URL that address eventually produces. Only the
 * `github:` shorthand fixes that URL in giget's own code:
 * `https://api.github.com/repos/<repo>/tarball/<ref>`. (Node's fetch drops the
 * `Authorization` header on the cross-origin redirect GitHub answers with, so
 * the token stops at api.github.com and never reaches codeload.)
 *
 * Every other accepted source lets somebody else choose that host:
 *
 * - An `https://` address goes to giget's `http` provider, which — when the
 *   address ends in `.json` or the response is JSON — reads the REMOTE'S OWN
 *   JSON and takes `tar` from it. The remote names any host it likes and gets
 *   the token. `https://github.com/<attacker>/<repo>/raw/main/template.json`
 *   passes every host check there is, because the host really is github.com;
 *   the bytes behind it are the attacker's. A github.com address is therefore
 *   no safer here than any other, which is why this asks about the shorthand
 *   and not about the host.
 * - `gitlab:` and `bitbucket:` are other people's hosts outright.
 * - A bare `owner/repo` goes to giget's public template REGISTRY, which needs
 *   no credential and answers with the same remote-chosen `tar` field.
 *
 * Almost nothing is lost by withholding the token from `https://` sources: the
 * fallback runs only after `git clone` failed, and a private GitHub repository
 * is cloned by the primary strategy with the token attached
 * ({@link execGitClone}). One real case does go with it — a PRIVATE GitHub
 * release asset (`https://github.com/org/repo/releases/download/v1/x.tar.gz`)
 * is not a repository, genuinely needs the token on its first hop, and giget's
 * non-JSON http branch would have fetched it. It is dropped deliberately,
 * because no check can tell it apart from the indirection above: both are
 * `https://github.com/…` addresses whose bytes GitHub serves on somebody
 * else's behalf, and only the response decides which one it turns out to be.
 *
 * @param source - The raw template source a person supplied.
 * @returns `true` when the GitHub token may be passed to giget for it.
 */
function gigetTarballHostIsGitHub(source: string): boolean {
  return source.startsWith('github:');
}

/**
 * Classify a giget or git error into a known error category.
 *
 * @param err - The thrown error object
 * @returns Classified error code
 */
export function classifyGigetError(err: unknown): TemplateErrorCode {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (lower.includes('timeout') || lower.includes('timed out')) return 'TIMEOUT';
  if (lower.includes('404') || lower.includes('not found') || lower.includes('does not exist'))
    return 'NOT_FOUND';
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('authentication') ||
    lower.includes('permission denied')
  )
    return 'AUTH_ERROR';
  if (lower.includes('no space') || lower.includes('disk full') || lower.includes('enospc'))
    return 'DISK_FULL';
  if (lower.includes('already exists') || lower.includes('eexist')) return 'DIRECTORY_EXISTS';
  if (
    lower.includes('enotfound') ||
    lower.includes('enetunreach') ||
    lower.includes('econnrefused') ||
    lower.includes('network')
  )
    return 'NETWORK_ERROR';

  return 'UNKNOWN';
}

/**
 * Execute `git clone --depth 1 --single-branch` with progress parsing.
 *
 * Removes the `.git` directory after a successful clone. Injects auth via the
 * URL when a token is available **and the URL names a GitHub host** — the
 * decision is made here, at the attachment point, so no caller of this
 * primitive can leak the operator's credential to a third party by handing it
 * an address it happens to hold a token for (DOR-1833). See
 * {@link isGitHubCredentialHost}.
 *
 * The clone runs with {@link hardenedGitEnv}: `GIT_ALLOW_PROTOCOL` confines the
 * author-supplied URL to safe transports (blocks the `ext::`/`file::` command
 * helpers, which fire at preview time before install consent), and
 * `GIT_TERMINAL_PROMPT=0` stops a private URL from hanging on a prompt. The URL
 * and target follow `--end-of-options`, so neither can be read as a flag. A
 * wall-clock {@link GIT_CLONE_TIMEOUT_MS} caps a stalled clone.
 *
 * @param url - Git clone URL
 * @param target - Target directory path
 * @param auth - Optional GitHub token. Embedded in the URL only when `url`
 *   addresses a GitHub host; for any other host the clone runs unauthenticated.
 * @param onProgress - Optional progress callback
 */
export async function execGitClone(
  url: string,
  target: string,
  auth?: string,
  onProgress?: ProgressCallback
): Promise<void> {
  const cloneUrl = withGitHubToken(url, auth);
  // The clone runs in a folder DorkOS just made, never the server's own (its
  // `.git/config` could name a program that sees the token); so the target is
  // made absolute against the folder it was named from.
  const destination = path.resolve(target);
  const fresh = freshGitFolder();

  return new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'git',
      [
        // The hardening as `-c` too: the environment copy is read only by git
        // 2.31 and later, and this repo supports 2.25.
        ...internalGitArgs(),
        'clone',
        '--depth',
        '1',
        '--single-branch',
        '--progress',
        // Everything after this is a value, never a flag. The URL reaching here
        // is author- or operator-supplied, and one starting with `-` would
        // otherwise be offered to git as an option — the same fourth layer the
        // marketplace's other two git call sites already carry, added so the
        // claim "every helper passes the destination as one argv element after
        // `--end-of-options`" is true of the clone primitive too (DOR-1799).
        // Supported since git 2.24, below this repo's 2.25 floor.
        '--end-of-options',
        cloneUrl,
        destination,
      ],
      {
        cwd: fresh.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Confine git to safe transports so an author-controlled URL cannot
        // reach the `ext::`/`file::` helpers and run arbitrary commands.
        env: { ...hardenedGitEnv(), ...fresh.env },
        timeout: GIT_CLONE_TIMEOUT_MS,
      }
    );

    let stderr = '';

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;

      if (!onProgress) return;

      // Parse progress lines: "Receiving objects:  42% (100/238)"
      const receivingMatch = text.match(/Receiving objects:\s+(\d+)%/);
      if (receivingMatch) {
        onProgress(parseInt(receivingMatch[1], 10), 'receiving');
        return;
      }

      const resolvingMatch = text.match(/Resolving deltas:\s+(\d+)%/);
      if (resolvingMatch) {
        onProgress(parseInt(resolvingMatch[1], 10), 'resolving');
      }
    });

    // Cast needed: multiple @types/node versions in the monorepo cause
    // ChildProcessByStdio to lose .on() overloads under pnpm strict hoisting
    const procEvents = proc as unknown as EventEmitter;
    procEvents.on('error', (err: Error) => {
      fresh.dispose();
      reject(err);
    });

    procEvents.on('close', async (code: number | null) => {
      fresh.dispose();
      if (code !== 0) {
        reject(new Error(`git clone exited with code ${code}: ${redactAuthTokens(stderr)}`));
        return;
      }

      // Remove .git directory after successful clone
      try {
        await rm(path.join(destination, '.git'), { recursive: true, force: true });
      } catch (err) {
        logger.warn('Failed to remove .git directory after clone', { err });
      }

      resolve();
    });
  });
}

/**
 * Download a template from a git source with giget fallback.
 *
 * Tries `git clone --depth 1` first for speed and auth support. If git
 * fails, falls back to giget (tarball download) with a 30-second timeout.
 *
 * The address is checked before either strategy runs, not between them
 * (DOR-1825): the fallback fires precisely when the first strategy failed, so a
 * guard placed on the clone alone would hand every address it refused straight
 * to giget. See {@link isSupportedTemplateSource}.
 *
 * @param source - Template source (e.g. `github:org/repo`, full URL)
 * @param targetPath - Local directory to download into
 * @param onProgress - Optional progress callback for git clone
 * @throws {TemplateDownloadError} With code `UNSUPPORTED_SOURCE` when `source`
 *   is not an address DorkOS downloads templates from. Nothing is fetched, and
 *   no subprocess starts.
 */
export async function downloadTemplate(
  source: string,
  targetPath: string,
  onProgress?: ProgressCallback
): Promise<void> {
  assertSupportedTemplateSource(source);

  const gitUrl = resolveGitUrl(source);
  const auth = resolveGitAuth();

  // Primary: git clone
  try {
    await execGitClone(gitUrl, targetPath, auth, onProgress);
    return;
  } catch (gitErr) {
    const redactedError =
      gitErr instanceof Error
        ? new Error(redactAuthTokens(gitErr.message))
        : redactAuthTokens(String(gitErr));
    logger.debug('Git clone failed, falling back to giget', { source, error: redactedError });
  }

  // Fallback: giget with timeout
  try {
    const { downloadTemplate: gigetDownload } = await import('giget');

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error('giget download timed out after 30s')),
        GIGET_TIMEOUT_MS
      );
    });

    try {
      await Promise.race([
        gigetDownload(source, {
          dir: targetPath,
          force: false,
          // giget attaches `auth` as an `Authorization: Bearer` header to the
          // tarball URL its provider produces — a URL the REMOTE gets to choose
          // for every source but the `github:` shorthand (DOR-1833).
          auth: gigetTarballHostIsGitHub(source) ? auth : undefined,
        }),
        timeoutPromise,
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (gigetErr) {
    const code = classifyGigetError(gigetErr);
    throw new TemplateDownloadError(
      `Template download failed: ${gigetErr instanceof Error ? gigetErr.message : String(gigetErr)}`,
      code,
      gigetErr
    );
  }
}
