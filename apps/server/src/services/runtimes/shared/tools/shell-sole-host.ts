/**
 * Whether a shell command that fetches reached one host alone, and one repo alone, for the trusted
 * source check (spec `fewer-asks` §7.2). A trusted host only covers a command that could not have
 * reached anywhere else, so this is strict on purpose: anything it can't read for certain is not
 * sole, and the read marks as it always did.
 *
 * Only `curl`, `gh` and `git` are read, run directly: a wrapper in front of them (`xargs`, `env`,
 * `sudo`, `timeout`) can hand them more arguments, so it is never sole, and nor is any other
 * program that fetches (an interpreter, `ssh`, `nc`, `wget`). `curl` counts only with `-q` as its
 * first word, which skips `~/.curlrc`. `gh` and `git` count only for a short list of built-in
 * subcommands, since any other name can be a user alias or an extension that runs anything. Within
 * those three, a command is not sole when any word:
 *
 * - expands, sets a variable, or holds whitespace, a backslash or a control character (a URL parser
 *   and the program can disagree about the host);
 * - is a URL with a user part (`@`) or an explicit port, a bare host, an IP address or `localhost`;
 * - is a flag not on that program's short list of flags that change nothing about where it goes or
 *   how (`curl`, and `git` after its subcommand), one before `git`'s subcommand other than where
 *   it runs (`-C`), `--`, which hands the rest on untouched, or `gh --hostname`;
 * - for `curl`, is any bare word that is not a known flag's value, since `curl` fetches each one.
 *
 * `gh` counts only when it names its repo (`-R owner/name`, or a `github.com` address); it reads
 * its host from `GH_HOST` in its environment, which the command line does not show, so a trusted
 * `github.com` entry assumes that is not set.
 *
 * A repo is sole only when every part that fetches names it and none names another. A search
 * (`--search`, `--owner`, a query word with `:`) and a code-host address with no `owner/name` name
 * no one repo; `gh search` and `gh api` are not on the list at all.
 *
 * @module services/runtimes/shared/tools/shell-sole-host
 */
import { TRUSTED_CODE_HOSTS } from '@dorkos/shared/permissions';
import { commandOf } from '../../claude-code/shell-guard/shell-command.js';
import type { ShellSegment } from '../../claude-code/shell-guard/shell-words.js';
import { commandReadsOutsideTextBesidesFetches } from './shell-outside-text.js';

/** A web address in a word. */
const URL_IN_WORD = /^(?:git\+)?(?:https?|wss?|ftp|ssh|git):\/\//i;

/** An scp-style git address: `git@github.com:owner/name.git`. */
const SCP_ADDRESS = /^[\w.-]+@([\w.-]+):([\w.-]+\/[\w.-]+?)(?:\.git)?$/;

/** A repo spelled `owner/name`. */
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** A variable set for the command: `GH_HOST=…`. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A bare word that names a host: `example.com/x`, `10.0.0.5`, `[::1]`, `localhost`. */
const HOST_WORD =
  /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+|\d+(?:\.\d+){1,3}|\[[0-9a-f:.]*\]|localhost)(?::\d+)?(?:[/?#]|$)/i;

/** `curl`'s short flags that change nothing about where it goes, alone or clustered. */
const CURL_SAFE_CLUSTER = /^-[sSfvIG#]+$/;

/** `curl`'s long flags that change nothing about where it goes. */
const CURL_SAFE_LONG: ReadonlySet<string> = new Set([
  '--silent',
  '--show-error',
  '--fail',
  '--fail-with-body',
  '--verbose',
  '--head',
  '--get',
  '--compressed',
  '--progress-bar',
  '--no-progress-meter',
]);

/** `curl` flags whose next word (or `=value`) is a value, not an address. */
const CURL_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-H',
  '--header',
  '-o',
  '--output',
  '-X',
  '--request',
  '-d',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-urlencode',
  '--json',
  '-A',
  '--user-agent',
  '-w',
  '--write-out',
  '-m',
  '--max-time',
  '--connect-timeout',
  '-u',
  '--user',
  '--retry',
]);

/**
 * `git` flags after its subcommand that change nothing about where it goes or how. Any other flag
 * (`--config`, `-u`/`--upload-pack`, `--recurse-submodules`, …) is not sole.
 */
const GIT_SAFE_FLAGS: ReadonlySet<string> = new Set([
  '--single-branch',
  '--no-tags',
  '--tags',
  '-q',
  '--quiet',
  '--prune',
  '--ff-only',
  '--rebase',
  '--no-rebase',
  '--heads',
  '--refs',
]);

/** `git` flags after its subcommand whose next word (or `=value`) is a value, not an address. */
const GIT_SUB_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--depth',
  '--branch',
  '-b',
  '--filter',
  '--format',
  '-o',
  '--output',
  '--prefix',
]);

/** `git` flags before its subcommand whose next word is their value; any other there is not sole. */
const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-C',
  '--git-dir',
  '--work-tree',
  '--namespace',
]);

/** `gh` flags that point it at another host. */
const GH_ELSEWHERE: ReadonlySet<string> = new Set(['--hostname']);

/**
 * The built-in subcommands read: any other name may be a user alias (`gh alias set --shell`,
 * `git config alias.x '!…'`) or a `gh` extension, which can fetch from anywhere.
 */
const SUBCOMMANDS: Readonly<Record<'gh' | 'git', ReadonlySet<string>>> = {
  gh: new Set(['pr', 'issue', 'repo', 'release', 'run', 'workflow', 'gist', 'label', 'browse']),
  git: new Set(['clone', 'fetch', 'pull', 'ls-remote', 'archive']),
};

/** `gh` flags whose query reaches past one repo. */
const GH_SEARCHES: ReadonlySet<string> = new Set(['--search', '-S', '--owner']);

/** A word a URL parser and a program could read differently, or that expands. */
function unreadable(word: string): boolean {
  if (/[\s\\$`]/.test(word)) return true;
  for (let i = 0; i < word.length; i += 1) {
    const code = word.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** One URL word's host and, on a code host, its repo; `null` when it can't be read for certain. */
function urlOf(word: string): { host: string; repo?: string } | null {
  if (word.includes('@')) return null;
  let url: URL;
  try {
    url = new URL(word.replace(/^git\+/i, ''));
  } catch {
    return null;
  }
  if (!url.hostname || url.port !== '' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!TRUSTED_CODE_HOSTS.includes(host)) return { host };
  const [owner, name] = url.pathname.split('/').filter(Boolean);
  const repo = owner && name ? `${owner}/${name.replace(/\.git$/, '')}` : undefined;
  return { host, ...(repo && REPO.test(repo) ? { repo } : {}) };
}

/** What one fetching command named. */
interface Named {
  host: string;
  repos: string[];
  /** It may have reached a repo it does not name: a search, an API call, an address with none. */
  repoUnknown: boolean;
}

/** What one fetching command named, or `null` when anything in it could reach elsewhere. */
function namedBy(segment: ShellSegment): Named | null {
  const { verb } = commandOf(segment);
  const words = segment.words;
  // Run directly: a wrapper in front (`xargs`, `env`, `sudo`) can add arguments of its own.
  if (words[0] !== verb) return null;
  const program = verb.toLowerCase();
  if (program !== 'curl' && program !== 'gh' && program !== 'git') return null;
  if (words.some((word) => unreadable(word) || ASSIGNMENT.test(word))) return null;
  // `-q` first skips `~/.curlrc`, which could add addresses or a proxy the command doesn't show.
  if (program === 'curl' && words[1] !== '-q') return null;
  const hosts = new Set<string>();
  const repos: string[] = [];
  let repoUnknown = false;
  let subcommand: string | undefined;
  const addRepo = (repo: string) => {
    if (!REPO.test(repo)) return false;
    repos.push(repo);
    return true;
  };
  for (let i = program === 'curl' ? 2 : 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (URL_IN_WORD.test(word)) {
      const found = urlOf(word);
      if (!found) return null;
      hosts.add(found.host);
      if (found.repo) repos.push(found.repo);
      else if (TRUSTED_CODE_HOSTS.includes(found.host)) repoUnknown = true;
      continue;
    }
    const scp = program === 'git' ? SCP_ADDRESS.exec(word) : null;
    if (scp?.[1]) {
      const host = scp[1].toLowerCase();
      hosts.add(host);
      if (TRUSTED_CODE_HOSTS.includes(host)) repos.push(scp[2]!);
      continue;
    }
    if (word.includes('://') || word.includes('@')) return null;
    if (word.startsWith('-')) {
      const eq = word.indexOf('=');
      const flag = eq === -1 ? word : word.slice(0, eq);
      const inline = eq === -1 ? undefined : word.slice(eq + 1);
      if (program === 'curl') {
        if (CURL_SAFE_CLUSTER.test(word) || CURL_SAFE_LONG.has(word)) continue;
        if (!CURL_VALUE_FLAGS.has(flag)) return null;
        const value = inline ?? words[(i += 1)];
        if (value === undefined || value.includes('://') || HOST_WORD.test(value)) return null;
        continue;
      }
      // `--` hands the rest on untouched: to `git` from `gh repo clone`, or to a path.
      if (word === '--') return null;
      if (program === 'git') {
        if (subcommand === undefined) {
          if (!GIT_VALUE_FLAGS.has(flag)) return null;
          if (inline === undefined) i += 1;
          continue;
        }
        if (GIT_SAFE_FLAGS.has(word)) continue;
        if (!GIT_SUB_VALUE_FLAGS.has(flag)) return null;
        const value = inline ?? words[(i += 1)];
        if (value === undefined || value.includes('://') || HOST_WORD.test(value)) return null;
        continue;
      }
      if (program === 'gh') {
        if (GH_ELSEWHERE.has(flag)) return null;
        if (GH_SEARCHES.has(flag)) repoUnknown = true;
        if (flag === '-R' || flag === '--repo') {
          if (!addRepo(inline ?? words[(i += 1)] ?? '')) return null;
          continue;
        }
      }
      if (inline !== undefined && (inline.includes('://') || HOST_WORD.test(inline))) return null;
      continue;
    }
    // `curl` fetches every bare word it is given; `git` reads `host:path` as an address.
    if (program === 'curl' || HOST_WORD.test(word)) return null;
    if (subcommand === undefined) {
      if (!SUBCOMMANDS[program].has(word)) return null;
      subcommand = word;
      continue;
    }
    if (program === 'git' && word.includes(':')) return null;
    if (program === 'gh') {
      // A query word (`repo:other/x`, `org:other`) reaches past one repo; `owner/name` names one.
      if (word.includes(':')) repoUnknown = true;
      else addRepo(word);
    }
  }
  if (program !== 'curl' && subcommand === undefined) return null;
  if (program === 'gh') {
    // `gh` names no host; without a repo it would read one from the checkout, unseen here.
    if (hosts.size === 0 && repos.length === 0) return null;
    if (hosts.size === 0) hosts.add('github.com');
  }
  if (hosts.size !== 1) return null;
  return { host: [...hosts][0]!, repos, repoUnknown };
}

/**
 * Whether a command line's fetching parts reached one host alone, and one repo alone. Nothing
 * else on the line may read outside text either.
 *
 * @param command - The command line.
 * @param fetching - Its parts that fetch from the network.
 * @param cwd - Where it runs, when known; unknown is never sole.
 */
export function soleness(
  command: string,
  fetching: readonly ShellSegment[],
  cwd: string | undefined
): { soleHost?: true; soleRepo?: true } {
  // With no folder known, a relative path names nothing outside, so nothing else can be ruled out.
  if (cwd === undefined) return {};
  const named: Named[] = [];
  for (const segment of fetching) {
    const one = namedBy(segment);
    if (!one) return {};
    named.push(one);
  }
  if (named.length === 0 || new Set(named.map((one) => one.host)).size !== 1) return {};
  if (commandReadsOutsideTextBesidesFetches(command, { cwd })) return {};
  const repos = new Set(named.flatMap((one) => one.repos.map((repo) => repo.toLowerCase())));
  const everyNamesOne = named.every((one) => one.repos.length > 0 && !one.repoUnknown);
  return { soleHost: true, ...(everyNamesOne && repos.size === 1 ? { soleRepo: true } : {}) };
}
