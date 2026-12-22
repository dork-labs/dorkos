/* global console, fetch, URL */
/**
 * Security's path lists, and the read-only GitHub helpers the design-token
 * guard uses.
 *
 * - The lists: `fixtures/security-path-pattern.regex` (one entry per line) and
 *   `fixtures/security-deep-path-pattern.regex` (the P0 deep-review list, one
 *   pattern). {@link securityPathPattern}, {@link securityDeepPathPattern} and
 *   {@link touchesSecurity} are how every reader matches them: scripts/open-pr.sh,
 *   scripts/text-only-scope.mjs, scripts/security-paths-check.mjs,
 *   scripts/daily-sweep.sh and packages/ci-steward. tools/security-approve
 *   keeps a copy of the main list that security-path-parity.test.mjs holds equal.
 * - {@link workflowFiles} and {@link judgeFiles}: the files that put a merged PR on
 *   the daily sweep's P0 list beside the deep-review list.
 * - {@link githubApi}, {@link groupMembers} and {@link queuedSensitiveDiff}: what
 *   scripts/design-tokens/rule-guard.ts reads to judge its own override label.
 *
 * Node built-ins only: the daily sweep checks out this file and the two lists alone.
 *
 * @module security-gate
 */
import { readFileSync } from 'node:fs';

/**
 * A one-entry-per-line security path list, joined into one pattern: each
 * non-empty line, trimmed, is a regex on its own, and the lines are joined with
 * `|`. A line is refused (and the whole list with it) when it does not compile
 * alone, holds a `|` outside any group (two entries on one line), or repeats
 * another line, so a list cannot be read as something other than its lines.
 * Both homes of the list (the reviewed fixture and
 * `tools/security-approve/Policy.swift`) are read through this rule.
 *
 * @param {string | undefined} text - The list, one entry per line.
 * @returns {string} The joined pattern.
 */
export function joinPathEntries(text) {
  if (typeof text !== 'string') throw new Error('Security path list missing');
  const entries = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (entries.length === 0) throw new Error('Security path list missing');
  const seen = new Set();
  for (const entry of entries) {
    // A comment line is refused, never matched as text.
    if (entry.startsWith('#')) throw new Error(`Security path list line is a comment: ${entry}`);
    if (seen.has(entry)) throw new Error(`Security path list repeats an entry: ${entry}`);
    seen.add(entry);
    if (hasTopLevelBar(entry))
      throw new Error(`Security path list line holds two entries: ${entry}`);
    try {
      new RegExp(entry);
    } catch (error) {
      throw new Error(`Security path list line is not a pattern on its own: ${entry}`, {
        cause: error,
      });
    }
  }
  return entries.join('|');
}

/** Whether a pattern has a `|` outside every group (escapes and classes skipped). */
function hasTopLevelBar(entry) {
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < entry.length; i++) {
    const c = entry[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) return true;
  }
  return false;
}

/**
 * The security path list's one home: one entry per line, each a pattern alone,
 * joined by {@link joinPathEntries}. Every reader goes through
 * {@link securityPathPattern}; `tools/security-approve/Policy.swift` keeps a copy
 * that security-path-parity.test.mjs holds equal to it.
 */
export const SECURITY_PATH_LIST = new URL(
  './fixtures/security-path-pattern.regex',
  import.meta.url
);

/** The P0 deep-review list's one home: a single pattern on one line. */
export const SECURITY_DEEP_PATH_LIST = new URL(
  './fixtures/security-deep-path-pattern.regex',
  import.meta.url
);

/** The security path pattern, from {@link SECURITY_PATH_LIST}. */
export function securityPathPattern() {
  return joinPathEntries(readFileSync(SECURITY_PATH_LIST, 'utf8'));
}

/** The P0 deep-review pattern, from {@link SECURITY_DEEP_PATH_LIST}. */
export function securityDeepPathPattern() {
  return deepPatternOf(readFileSync(SECURITY_DEEP_PATH_LIST, 'utf8'));
}

/**
 * The deep-review pattern a list file holds: exactly one non-empty line, with no
 * space or carriage return around it, that compiles as a regex.
 *
 * @param {string} text - The file.
 * @returns {string} The pattern.
 */
export function deepPatternOf(text) {
  const lines = text.split('\n').filter(Boolean);
  if (lines.length !== 1 || !lines[0] || lines[0] !== lines[0].trim()) {
    throw new Error('Security deep-review path list must be one pattern on one line');
  }
  new RegExp(lines[0]);
  return lines[0];
}

// Match marketplace S3b's expansion fold in addition to RegExp's simple Unicode
// fold (notably sharp-s -> ss). Keep the original path: folding only adds matches.
function fullFold(path) {
  return path.normalize('NFC').toLowerCase().toUpperCase().toLowerCase();
}

/**
 * Whether any file, by either name of a rename, matches `pattern`: the exact match
 * first, then Unicode case-insensitive and fully folded forms. Folding only adds
 * matches.
 *
 * @param {{filename: string, previous_filename?: string}[]} files The changed files.
 * @param {string} pattern A path list, as {@link securityPathPattern} returns it.
 * @returns {boolean} Whether any file is on the list.
 */
export function touchesSecurity(files, pattern) {
  const exact = new RegExp(pattern);
  const matcher = new RegExp(pattern, 'iu');
  return files.some((file) =>
    [file.filename, file.previous_filename].some(
      (path) =>
        path &&
        // Flags can remove matches for lookaheads and negated classes. Preserve
        // the original flagless verdict before adding folded matches.
        (exact.test(path) ||
          [path, fullFold(path), fullFold(path.normalize('NFKC'))].some((form) =>
            matcher.test(form)
          ))
    )
  );
}

/** Walk the queue's commit chain, rather than trusting the PR number in its ref.
 * A cumulative group includes earlier entries, even with a one-PR merge limit.
 * Missing/dequeued/rebuilt entries fail closed instead of approving an old group.
 */
export function groupMembers(entries, group) {
  const members = [];
  const seen = new Set();
  let head = group.head_sha;
  while (head !== group.base_sha) {
    if (seen.has(head)) throw new Error('Cycle in merge queue');
    seen.add(head);
    const matches = entries.filter((entry) => entry.headCommit?.oid === head);
    if (matches.length !== 1) throw new Error(`Cannot resolve queued commit ${head}`);
    const entry = matches[0];
    if (!entry.pullRequest?.headRefOid || !entry.baseCommit?.oid)
      throw new Error('Incomplete queue entry');
    members.unshift(entry);
    head = entry.baseCommit.oid;
  }
  if (!members.length) throw new Error('Empty merge group');
  return members;
}

/** A workflow file, by path. Reusable workflows live here too. */
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;

/**
 * The files that decide what counts as a security path: the scripts under
 * `.github/scripts/` named `security-*` and the two path lists in its `fixtures/`.
 */
const JUDGE_FILE = /^\.github\/scripts\/(?:fixtures\/)?security-[^/]*$/i;

/**
 * The workflow files a PR touches, either side of a rename, removals included.
 *
 * @param {{filename: string, previous_filename?: string}[]} files The PR's changed files.
 * @returns {string[]} The current names of those files.
 */
export function workflowFiles(files) {
  return files
    .filter((file) =>
      [file.filename, file.previous_filename].some((path) => path && WORKFLOW_FILE.test(path))
    )
    .map((file) => file.filename);
}

/**
 * The files a PR touches that decide what counts as a security path ({@link
 * JUDGE_FILE}), either side of a rename.
 *
 * @param {{filename: string, previous_filename?: string}[]} files The PR's changed files.
 * @returns {string[]} The current names of those files.
 */
export function judgeFiles(files) {
  return files
    .filter((file) =>
      [file.filename, file.previous_filename].some((path) => path && JUDGE_FILE.test(path))
    )
    .map((file) => file.filename);
}

function validateFiles(files) {
  if (
    !Array.isArray(files) ||
    files.some(
      (file) =>
        !file ||
        typeof file.filename !== 'string' ||
        !file.filename ||
        (file.previous_filename !== undefined && typeof file.previous_filename !== 'string')
    ) ||
    new Set(files.map((file) => file.filename)).size !== files.length
  )
    throw new Error('Incomplete or invalid file list');
  return files;
}

/**
 * Whether a queued entry's own diff, compared between its pinned base and head,
 * touches `pattern`. Any incomplete or unreadable file list refuses (throws).
 *
 * @param {object} api A client from {@link githubApi}.
 * @param {string} base The entry's base commit.
 * @param {string} sha The entry's head commit.
 * @param {string} pattern The path pattern to match.
 * @returns {Promise<boolean>} Whether the diff touches the pattern.
 */
export async function queuedSensitiveDiff(api, base, sha, pattern) {
  return touchesSecurity(await queuedFiles(api, base, sha, pattern), pattern);
}

/** How many files compare lists at most; at this count it may have cut the list short. */
const COMPARE_FILE_CAP = 300;
/** Files per page of a commit's list, and the most pages GitHub serves (3,000 files). */
const COMMIT_PAGE_SIZE = 100;
const COMMIT_MAX_PAGES = 30;

/**
 * The files a queued entry changes, compared between its pinned base and head.
 * Compare lists at most 300; at that cap the entry's own commit is read in full.
 */
async function queuedFiles(api, base, sha, pattern) {
  if (!base || !sha || !pattern) throw new Error('Missing immutable comparison input');
  const comparison = await api.compare(base, sha);
  // Compare files appear only on page 1, independently of commit pagination.
  const files = strictFiles(comparison.files, 'Incomplete queued-head comparison');
  if (comparison.base_commit?.sha !== base || comparison.merge_base_commit?.sha !== base)
    throw new Error('Incomplete queued-head comparison');
  if (files.length < COMPARE_FILE_CAP) return files;
  return queuedCommitFiles(api, base, sha, files);
}

/** Same checks as {@link validateFiles}, plus: a rename must name the file it came from. */
function strictFiles(files, message) {
  if (
    !Array.isArray(files) ||
    files.some((file) => file?.status === 'renamed' && typeof file.previous_filename !== 'string')
  )
    throw new Error(message);
  try {
    return validateFiles(files);
  } catch (error) {
    throw new Error(message, { cause: error });
  }
}

/**
 * Every file a queued squash commit changes, page by page from `/commits/{sha}`.
 * The merge queue squashes, so an entry's head is one commit whose only parent is
 * the entry's base, and that commit's diff is the entry's diff. Each page must
 * name the same commit and that one parent. A short or empty page ends the list;
 * a full 30th page refuses, because GitHub stops at 3,000 and a list that long
 * cannot be told from a cut-off one. The full list must hold every file compare
 * already showed. Logs counts only, never names.
 */
async function queuedCommitFiles(api, base, sha, compared) {
  const refuse = (reason) => new Error(`Incomplete queued-head file list (${reason})`);
  const files = [];
  let pages = 0;
  for (;;) {
    if (pages === COMMIT_MAX_PAGES) throw refuse('cap');
    pages += 1;
    const commit = await api.commitPage(sha, pages);
    if (commit?.sha !== sha) throw refuse('sha');
    if (
      !Array.isArray(commit.parents) ||
      commit.parents.length !== 1 ||
      commit.parents[0]?.sha !== base
    )
      throw refuse('parent');
    if (!Array.isArray(commit.files)) throw refuse('page');
    files.push(...commit.files);
    if (commit.files.length < COMMIT_PAGE_SIZE) break;
  }
  // Duplicates across pages (a repeated page) refuse here too.
  strictFiles(files, refuse('file').message);
  const listed = new Map(files.map((file) => [file.filename, file.previous_filename]));
  if (
    files.length < compared.length ||
    compared.some(
      (file) => !listed.has(file.filename) || listed.get(file.filename) !== file.previous_filename
    )
  )
    throw refuse('superset');
  console.log(`Queued commit ${sha}: ${files.length} files over ${pages} pages`);
  return files;
}

/**
 * Minimal read-only GitHub client. Follows every page; API errors never become
 * empty results. The one POST is the GraphQL merge-queue read.
 *
 * @param {string} repository `owner/name`.
 * @param {string} token A token that can read the repository.
 * @param {string} [apiUrl] The API root.
 */
export function githubApi(repository, token, apiUrl = 'https://api.github.com') {
  const root = `${apiUrl}/repos/${repository}`;
  async function request(url, body) {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`GitHub API ${response.status} at ${new URL(url).pathname}`);
    return {
      data: await response.json(),
      next: /<([^>]+)>; rel="next"/.exec(response.headers.get('link') ?? '')?.[1],
    };
  }
  async function pages(path) {
    const values = [];
    const seen = new Set();
    let url = `${root}${path}${path.includes('?') ? '&' : '?'}per_page=100`;
    while (url) {
      if (seen.has(url)) throw new Error('Repeated pagination cursor');
      seen.add(url);
      const result = await request(url);
      const page = result.data;
      if (!Array.isArray(page)) throw new Error('Incomplete GitHub list response');
      values.push(...page);
      url = result.next;
    }
    return values;
  }
  return {
    pr: async (number) => (await request(`${root}/pulls/${number}`)).data,
    compare: async (base, sha) =>
      (
        await request(
          `${root}/compare/${encodeURIComponent(base)}...${encodeURIComponent(sha)}?per_page=1&page=1`
        )
      ).data,
    // One numbered page of a commit's files; the caller pages and checks the cap.
    commitPage: async (sha, page) =>
      (
        await request(
          `${root}/commits/${encodeURIComponent(sha)}?per_page=100&page=${encodeURIComponent(page)}`
        )
      ).data,
    timeline: (number) => pages(`/issues/${number}/timeline`),
    commit: async (sha) => (await request(`${root}/commits/${encodeURIComponent(sha)}`)).data,
    // Not a bare list, so not `pages`. One page of 100; a longer list refuses.
    async checkSuites(sha) {
      const { data } = await request(
        `${root}/commits/${encodeURIComponent(sha)}/check-suites?per_page=100`
      );
      if (!Array.isArray(data.check_suites) || data.total_count !== data.check_suites.length)
        throw new Error('Incomplete check suite list');
      return data.check_suites;
    },
    activity: (ref) => pages(`/activity?ref=${encodeURIComponent(ref)}`),
    async queue(baseRef) {
      const [owner, name] = repository.split('/');
      const entries = [];
      let after = null;
      do {
        const { data: result } = await request(`${apiUrl}/graphql`, {
          query: `query($owner:String!,$name:String!,$branch:String!,$after:String) {
            repository(owner:$owner,name:$name) { mergeQueue(branch:$branch) {
              entries(first:100,after:$after) { nodes {
                baseCommit { oid } headCommit { oid } pullRequest { number headRefOid }
              } pageInfo { hasNextPage endCursor } }
            } }
          }`,
          variables: { owner, name, branch: baseRef.replace(/^refs\/heads\//, ''), after },
        });
        if (result.errors) throw new Error('GitHub merge queue query failed');
        const page = result.data?.repository?.mergeQueue?.entries;
        if (!page) throw new Error('Merge queue unavailable');
        entries.push(...page.nodes);
        if (page.pageInfo.hasNextPage && !page.pageInfo.endCursor)
          throw new Error('Missing queue cursor');
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      return entries;
    },
  };
}
