/**
 * Main's known-failures list (DOR-5579): its shape, the rules every reader
 * applies, and the gate's reader and summary. `known-failures.ts` builds the
 * list; `quarantine-gate --known` reads it with `readKnownList`.
 *
 * Plain Node only, like `known-failures.ts` (main's copy runs with no install).
 */
import path from 'node:path';
import { testId, type Runner } from './test-id.ts';

/** More failures than this on main refuses the whole list. */
export const KNOWN_CAP = 25;
/** How long after the red stretch began the list is honoured (S2). */
export const KNOWN_WINDOW_HOURS = 4;
/** Who opens the main-red issue: main's own alarm (`scripts/main-red-alarm.sh`). */
export const ALARM_AUTHOR = 'github-actions[bot]';
/** The alarm's label. */
export const ALARM_LABEL = 'main-red';

/**
 * The only workflows the list serves (M4), with their alarm names and report
 * artifacts. `artifacts` ends in `*`: shard job `<shardJob> (i/N)` uploads
 * `<prefix>i`, and each job in `extraJobs` that ran uploads `<prefix><suffix>`.
 */
export const KNOWN_WORKFLOWS: Readonly<
  Record<
    string,
    {
      name: string;
      runner: Runner;
      artifacts: string;
      shardJob: string;
      extraJobs: Readonly<Record<string, string>>;
    }
  >
> = {
  'test.yml': {
    name: 'test',
    runner: 'vitest',
    artifacts: 'vitest-shard-report-*',
    shardJob: 'test-shard',
    extraJobs: { 'test-binary': 'binary', 'codex-sandbox': 'codex' },
  },
  'browser-test.yml': {
    name: 'browser-test',
    runner: 'playwright',
    artifacts: 'browser-results-shard-*',
    shardJob: 'browser-shard',
    extraJobs: {},
  },
};

/** One excusable test: its identity and how it fails on main. */
export interface KnownEntry {
  runner: Runner;
  file: string;
  title: string;
  signature: string;
}

/** The list file `known-failures --out` writes and `quarantine-gate --known` reads. */
export interface KnownList {
  schema: 1;
  workflow: string;
  runner: Runner;
  computed_at: string;
  run_id: number | null;
  run_url: string | null;
  sha: string | null;
  issue: number | null;
  red_since: string | null;
  /** The gate stops honouring the list at this time, by its own clock. */
  expires_at: string | null;
  entries: KnownEntry[];
  /** Why the list is empty, or what was left out; one sentence each. */
  notes: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A path relative to the repo root: no leading slash, drive, backslash, `.` or `..` segment. */
export function isRepoRelative(file: string): boolean {
  if (file === '' || file.startsWith('/') || /^[A-Za-z]:/.test(file) || file.includes('\\'))
    return false;
  return file.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** Changes from the supply chain (M3): manifests, lockfiles, npm config, pnpm hooks, patches. */
export const DEPENDENCY_FILE =
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.[^/]*)$|(?:^|\/)patches\//;

/**
 * The never-excuse list: one repo-relative file, or directory ending in `/`,
 * per line; `#` starts a comment line. Throws on a line that is not
 * repo-relative, so a damaged list reads as unreadable, never as shorter.
 *
 * @param text - The file.
 */
export function parseNeverExcuse(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (!isRepoRelative(line.replace(/\/$/, '')))
      throw new Error(`never-excuse line is not a repo-relative path: ${line}`);
    out.push(line);
  }
  if (out.length === 0) throw new Error('the never-excuse list is empty');
  return out;
}

/**
 * Why a repo-relative test file may never be excused, or null (M2, all but the
 * Security path list, which needs main's reader and is applied by the caller).
 *
 * @param file - Repo-relative.
 * @param never - Parsed never-excuse entries; omit to check the fixed rules only.
 */
export function refusesFile(file: string, never: readonly string[] = []): string | null {
  if (/census|parity/i.test(path.posix.basename(file))) return 'a census or parity suite';
  if (/^(?:packages\/ci-steward|scripts|\.github)\//.test(file))
    return 'under packages/ci-steward/, scripts/ or .github/';
  if (never.some((n) => (n.endsWith('/') ? file.startsWith(n) : file === n)))
    return 'on ci/security/never-excuse.txt';
  return null;
}

/** The repo-relative file a test id names (Playwright's are relative to apps/e2e/tests). */
export function repoFile(runner: Runner, file: string): string {
  return runner === 'playwright' ? `apps/e2e/tests/${file}` : file;
}

/** What the gate read from `--known`. */
export interface KnownRead {
  entries: KnownEntry[];
  notes: string[];
  run_url: string | null;
  issue: number | null;
}

/**
 * Read a list file for the gate. Anything wrong ignores the whole list, so
 * every failure blocks. The fixed M2 rules are applied again here.
 *
 * @param text - The file, or null when absent.
 * @param runner - The gate's runner.
 * @param now - The gate's clock, against `expires_at`.
 */
export function readKnownList(text: string | null, runner: Runner, now: Date): KnownRead {
  const none = (why: string): KnownRead => ({
    entries: [],
    notes: [`main's known-failures list is ignored: ${why}`],
    run_url: null,
    issue: null,
  });
  if (text === null || text.trim() === '') return none('there is no list file.');
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return none('the list file is not JSON.');
  }
  if (!isObj(doc) || doc.schema !== 1 || doc.runner !== runner || !Array.isArray(doc.entries))
    return none(`the list file is not a ${runner} list.`);
  const notes = Array.isArray(doc.notes) ? doc.notes.filter((n) => typeof n === 'string') : [];
  if (doc.entries.length === 0)
    return {
      entries: [],
      notes: notes.length ? notes : ['main has no known failures.'],
      run_url: null,
      issue: null,
    };
  if (doc.entries.length > KNOWN_CAP) return none(`it holds more than ${KNOWN_CAP} entries.`);
  const expires = Date.parse(String(doc.expires_at));
  if (Number.isNaN(expires) || now.getTime() >= expires) return none('it has expired.');
  if (typeof doc.run_url !== 'string' || typeof doc.issue !== 'number')
    return none('it names no main run or issue.');
  const entries: KnownEntry[] = [];
  const seen = new Set<string>();
  for (const e of doc.entries) {
    if (
      !isObj(e) ||
      e.runner !== runner ||
      typeof e.file !== 'string' ||
      typeof e.title !== 'string' ||
      typeof e.signature !== 'string' ||
      e.signature === ''
    )
      return none('an entry is malformed.');
    const entry: KnownEntry = { runner, file: e.file, title: e.title, signature: e.signature };
    const file = repoFile(runner, entry.file);
    if (!isRepoRelative(file) || refusesFile(file) !== null)
      return none(`${testId(entry)} may never be excused.`);
    if (seen.has(testId(entry))) return none(`${testId(entry)} is listed twice.`);
    seen.add(testId(entry));
    entries.push(entry);
  }
  return { entries, notes, run_url: doc.run_url, issue: doc.issue };
}

/**
 * The job-summary block naming every test a gate excused, with main's run and
 * the main-red issue (printed apart from the quarantine lane, S8).
 *
 * @param read - The list the gate used.
 * @param excused - The ids the gate excused.
 * @param repo - `owner/name`, for the issue link.
 */
export function renderKnownSummary(
  read: KnownRead,
  excused: readonly string[],
  repo: string
): string {
  const out = ["#### Main's known failures", ''];
  if (excused.length === 0) out.push('Nothing was excused as a known failure on main.');
  else {
    const issue =
      read.issue === null
        ? 'unknown'
        : `[#${read.issue}](https://github.com/${repo}/issues/${read.issue})`;
    out.push(
      `${excused.length} failure(s) excused because main fails them the same way. Main's run: ${read.run_url ?? 'unknown'}; issue ${issue}.`,
      '',
      ...excused.map((id) => `- \`${id}\``)
    );
  }
  for (const n of read.notes) out.push(`- ${n}`);
  return out.join('\n');
}
