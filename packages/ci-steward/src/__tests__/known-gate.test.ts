/**
 * `quarantine-gate --known` through the CLI the queue calls (DOR-5579): main's
 * known failure is excused only when it fails here the same way (S1), and
 * every refusal the gate had before still holds with a list in force: an
 * unlisted failure, a failure that belongs to no test, and a report whose own
 * tally disagrees with the tests it names.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../cli.ts';
import { failureSignature, readPlaywrightReport } from '../flaky.ts';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const NOW = '2026-12-01T12:00:00Z';
const FILE = 'apps/server/src/services/widgets/__tests__/widgets.test.ts';
const TITLE = 'widgets > counts every widget';
const ASSERT = 'AssertionError: expected 3 to be 2 // Object.is equality';
const failing = (line = 12, text = ASSERT) => ({
  fullName: TITLE,
  status: 'failed',
  failureMessages: [`${text}\n    at ${REPO}/${FILE}:${line}:5`],
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Run {
  tests?: object[];
  tally?: number;
  orphan?: boolean;
  /** Overrides on main's list, or its raw text; `entry` overrides its one entry. */
  list?: Record<string, unknown> | string;
  entry?: Record<string, unknown>;
  now?: string;
}

/** One shard report and main's list on disk, then the gate as the queue runs it. */
function gate(run: Run = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'known-gate-'));
  dirs.push(dir);
  const tests = run.tests ?? [failing()];
  const failed = tests.filter((t) => (t as { status: string }).status === 'failed').length;
  const results: object[] = [
    { name: `${REPO}/${FILE}`, status: 'failed', assertionResults: tests },
  ];
  if (run.orphan) results.push({ name: `${REPO}/apps/x/broken.test.ts`, status: 'failed' });
  const file = (name: string, body: unknown) => {
    writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
    return path.join(dir, name);
  };
  const report = file('vitest-shard-report.json', {
    numFailedTests: run.tally ?? failed,
    success: false,
    testResults: results,
  });
  const entry = { runner: 'vitest', file: FILE, title: TITLE, signature: `${ASSERT} @ 12:5` };
  const known =
    typeof run.list === 'string'
      ? file('known.json', run.list)
      : file('known.json', {
          schema: 1,
          runner: 'vitest',
          run_url: 'https://github.com/dork-labs/dorkos/actions/runs/30',
          issue: 77,
          expires_at: '2026-12-01T14:00:00Z',
          entries: [{ ...entry, ...run.entry }],
          ...run.list,
        });
  const lane = file('quarantine.json', { schema: 1, updated_at: NOW, entries: [] });
  const summary = file('summary.md', '');
  let out = '';
  const args = ['quarantine-gate', '--runner', 'vitest', '--suite-exit', '1', '--list', lane];
  args.push('--known', known, '--reports', report, '--root', REPO, '--now', run.now ?? NOW);
  const io = { out: (s: string) => (out += s), err: (s: string) => (out += s) };
  const code = main(args, io, REPO, { stepSummary: summary });
  return { code, out, summary: readFileSync(summary, 'utf8') };
}

describe('quarantine-gate --known', () => {
  it("excuses main's known failure when it fails the same way, and names it with main's run and issue", () => {
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 failure(s) excused as main's own known failures");
    expect(r.summary).toContain(`vitest:${FILE} › ${TITLE}`);
    expect(r.summary).toContain('https://github.com/dork-labs/dorkos/actions/runs/30');
    expect(r.summary).toContain('#77');
  });

  it.each<[string, Run, string]>([
    ['S1: the same test failing at another line', { tests: [failing(40)] }, 'DIFFERENTLY'],
    [
      'S1: the same test failing another way',
      { tests: [failing(12, 'TypeError: x')] },
      'not quarantined',
    ],
    [
      'an unlisted failure beside a known one',
      { tests: [failing(), { fullName: 'widgets > another', status: 'failed' }] },
      'widgets > another',
    ],
    ['a failure that belongs to no test', { orphan: true }, 'belong to no test'],
    ['a report whose tally disagrees with itself', { tally: 2 }, 'disagrees with itself'],
    ['an expired list', { now: '2026-12-01T14:00:00Z' }, 'expired'],
    ['a malformed list', { list: '{' }, 'not JSON'],
    ['an empty list file', { list: '' }, 'no list file'],
    ['a scripts/ entry', { entry: { file: 'scripts/__tests__/x.test.ts' } }, 'never be excused'],
    ['an absolute entry', { entry: { file: `${REPO}/${FILE}` } }, 'never be excused'],
    ['an entry with no signature', { entry: { signature: '' } }, 'malformed'],
    ['a list for another runner', { list: { runner: 'playwright' } }, 'not a vitest list'],
    ['a list naming no issue', { list: { issue: null } }, 'no main run or issue'],
  ])('still fails: %s', (_name, run, says) => {
    const r = gate(run);
    expect(r.code).toBe(1);
    expect(r.out).toContain(says);
  });
});

describe('failure signatures', () => {
  it('drop colour, absolute paths and durations, and keep the test-file location', () => {
    const a = failureSignature(
      `\u001b[31mError: timed out after 5000ms reading /home/runner/x/y.json\u001b[39m\n at /home/runner/work/r/r/${FILE}:9:3`,
      FILE
    );
    const b = failureSignature(
      `Error: timed out after 5012ms reading /Users/me/x/y.json\n at ${REPO}/${FILE}:9:3`,
      FILE
    );
    expect(a).toBe('Error: timed out after <time> reading <path> @ 9:3');
    expect(b).toBe(a);
    expect(failureSignature('', FILE)).toBe('');
  });

  it("read Playwright's final attempt and its own location", () => {
    const error = {
      message: 'Error: expect(locator).toBeVisible() failed',
      location: { file: '/w/apps/e2e/tests/chat/send.spec.ts', line: 7, column: 2 },
    };
    const results = [{ error: { message: 'first try' } }, { error }];
    const spec = {
      file: 'chat/send.spec.ts',
      title: 's',
      tests: [{ status: 'unexpected', results }],
    };
    const [t] = readPlaywrightReport({ suites: [{ specs: [spec] }] });
    expect(t?.signature).toBe('Error: expect(locator).toBeVisible() failed @ 7:2');
  });
});
