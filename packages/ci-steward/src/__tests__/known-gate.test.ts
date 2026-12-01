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
const SIGNATURE = 'AssertionError: expected 3 to be 2 // Object.is equality @ 12:5';
const message = (line = 12, text = 'AssertionError: expected 3 to be 2 // Object.is equality') =>
  `${text}\n    at ${REPO}/${FILE}:${line}:5`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function scratch(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'known-gate-'));
  dirs.push(d);
  return d;
}

type Assertion = { fullName: string; status: string; failureMessages?: string[] };

/** A vitest shard report for FILE, plus optional extra files. */
function report(
  dir: string,
  tests: Assertion[],
  opts: { tally?: number; orphan?: boolean } = {}
): string {
  const failed = tests.filter((t) => t.status === 'failed').length;
  const results: object[] = [
    { name: `${REPO}/${FILE}`, status: failed ? 'failed' : 'passed', assertionResults: tests },
  ];
  if (opts.orphan) {
    results.push({
      name: `${REPO}/apps/server/src/broken.test.ts`,
      status: 'failed',
      assertionResults: [],
    });
  }
  const file = path.join(dir, 'vitest-shard-report.json');
  writeFileSync(
    file,
    JSON.stringify({ numFailedTests: opts.tally ?? failed, success: false, testResults: results })
  );
  return file;
}

/** Main's list, as `known-failures --out` writes it. */
function known(dir: string, over: Record<string, unknown> = {}, entry: object = {}): string {
  const file = path.join(dir, 'known.json');
  writeFileSync(
    file,
    JSON.stringify({
      schema: 1,
      workflow: 'test.yml',
      runner: 'vitest',
      computed_at: NOW,
      run_id: 30,
      run_url: 'https://github.com/dork-labs/dorkos/actions/runs/30',
      sha: '0'.repeat(40),
      issue: 77,
      red_since: '2026-12-01T10:00:00Z',
      expires_at: '2026-12-01T14:00:00Z',
      entries: [{ runner: 'vitest', file: FILE, title: TITLE, signature: SIGNATURE, ...entry }],
      notes: [],
      ...over,
    })
  );
  return file;
}

function gate(dir: string, reportFile: string, knownFile: string, now = NOW) {
  const lane = path.join(dir, 'quarantine.json');
  writeFileSync(lane, JSON.stringify({ schema: 1, updated_at: NOW, entries: [] }));
  const summary = path.join(dir, 'summary.md');
  writeFileSync(summary, '');
  let out = '';
  let err = '';
  const code = main(
    [
      'quarantine-gate',
      '--runner',
      'vitest',
      '--suite-exit',
      '1',
      '--list',
      lane,
      '--known',
      knownFile,
      '--reports',
      reportFile,
      '--root',
      REPO,
      '--now',
      now,
    ],
    { out: (s) => (out += s), err: (s) => (err += s) },
    REPO,
    { stepSummary: summary }
  );
  return { code, out, err, summary: readFileSync(summary, 'utf8') };
}

const failing = (line = 12): Assertion => ({
  fullName: TITLE,
  status: 'failed',
  failureMessages: [message(line)],
});

describe('quarantine-gate --known', () => {
  it("excuses main's known failure when it fails the same way, and names it with main's run and issue", () => {
    const dir = scratch();
    const r = gate(dir, report(dir, [failing()]), known(dir));
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 failure(s) excused as main's own known failures");
    expect(r.summary).toContain(`vitest:${FILE} › ${TITLE}`);
    expect(r.summary).toContain('https://github.com/dork-labs/dorkos/actions/runs/30');
    expect(r.summary).toContain('#77');
  });

  it('does not excuse the same test failing differently (S1)', () => {
    const dir = scratch();
    const r = gate(dir, report(dir, [failing(40)]), known(dir));
    expect(r.code).toBe(1);
    expect(r.out).toContain('fail DIFFERENTLY here');
    const other = scratch();
    const msg = gate(
      other,
      report(other, [
        { fullName: TITLE, status: 'failed', failureMessages: [message(12, 'TypeError: x')] },
      ]),
      known(other)
    );
    expect(msg.code).toBe(1);
  });

  it('still fails an unlisted failure beside a known one', () => {
    const dir = scratch();
    const r = gate(
      dir,
      report(dir, [failing(), { fullName: 'widgets > another', status: 'failed' }]),
      known(dir)
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain('widgets > another');
  });

  it('still fails a failure that belongs to no test', () => {
    const dir = scratch();
    const r = gate(dir, report(dir, [failing()], { orphan: true }), known(dir));
    expect(r.code).toBe(1);
    expect(r.err).toContain('belong to no test');
  });

  it('still fails a report whose tally disagrees with the tests it names', () => {
    const dir = scratch();
    const r = gate(dir, report(dir, [failing()], { tally: 2 }), known(dir));
    expect(r.code).toBe(1);
    expect(r.err).toContain('disagrees with itself');
  });

  it('ignores a list that expired, is malformed, is missing, or names a test that may never be excused', () => {
    const cases: Array<[string, (dir: string) => string, string?]> = [
      ['expired', (d) => known(d), '2026-12-01T14:00:00Z'],
      ['malformed', (d) => (writeFileSync(path.join(d, 'k'), '{'), path.join(d, 'k'))],
      ['missing', (d) => path.join(d, 'absent.json')],
      ['scripts/', (d) => known(d, {}, { file: 'scripts/__tests__/x.test.ts' })],
      ['absolute', (d) => known(d, {}, { file: `${REPO}/${FILE}` })],
      ['no signature', (d) => known(d, {}, { signature: '' })],
      ['other runner', (d) => known(d, { runner: 'playwright' })],
      ['no issue', (d) => known(d, { issue: null })],
    ];
    for (const [name, make, now] of cases) {
      const dir = scratch();
      expect(gate(dir, report(dir, [failing()]), make(dir), now).code, name).toBe(1);
    }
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
    expect(failureSignature(undefined, FILE)).toBe('');
  });

  it("read Playwright's final attempt and its own location", () => {
    const [t] = readPlaywrightReport({
      suites: [
        {
          specs: [
            {
              file: 'chat/send.spec.ts',
              title: 'sends',
              tests: [
                {
                  status: 'unexpected',
                  results: [
                    { error: { message: 'first try' } },
                    {
                      error: {
                        message: 'Error: expect(locator).toBeVisible() failed',
                        location: {
                          file: '/w/apps/e2e/tests/chat/send.spec.ts',
                          line: 7,
                          column: 2,
                        },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(t?.signature).toBe('Error: expect(locator).toBeVisible() failed @ 7:2');
  });
});
