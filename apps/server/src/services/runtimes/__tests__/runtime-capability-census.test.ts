/**
 * The runtime capabilities census: the pin between the matrix in
 * `packages/test-utils/src/runtime-capability-matrix.ts` and the tests meant to
 * prove it (DOR-2720), modeled on `packages/harness/src/__tests__/capabilities-census.test.ts`.
 * computer-local is not a column: it is OpenCode over a guest client, with no
 * capability of its own; `opencode/computer/__tests__/conformance.test.ts` runs
 * the shared suite on it (DOR-4902).
 *
 * A cell's status and evidence are claims. This test makes them structural:
 *
 * 1. it parsed a plausible number of rows and test titles (literal floors, so a
 *    broken parser cannot pass on nothing);
 * 2. every cell claiming `U` evidence has a test that runs for THAT runtime
 *    whose title starts with the row id or one of the row's conformance ids;
 * 3. no test title names an `RT-` id the registry does not have;
 * 4. no test in a runtime's own folder claims a cell marked `planned`,
 *    `not-supported` or `n/a` — a fixed cell has to be promoted;
 * 5. a row with a declared flag agrees with every runtime's declared
 *    capabilities: declared true is a cell that has it, declared false is one
 *    that does not;
 * 6. every cell but `supported` says why, and every `planned` cell names its
 *    ticket;
 * 7. `contributing/capabilities/runtimes.md` is exactly what the registry renders.
 * 8. Explicit `U` and `E` references name runnable test titles in their
 *    source files. Each `L` cell cites a checked-in live receipt for that
 *    runtime and a passing case in that receipt.
 *
 * ## Which tests count for which runtime
 *
 * A title in a runtime's own folder (`services/runtimes/<runtime>/`) counts for
 * that runtime. A title in the shared conformance suite counts for every
 * runtime whose `conformance.test.ts` runs it — all four today, against a
 * mocked backend, so every case is CI-deterministic.
 *
 * **The one thing this cannot see:** a conformance case that skips itself for
 * a runtime (a driver it was not given, a capability it does not declare)
 * still counts for that runtime here, because the census reads source rather
 * than results. Rule 5 closes most of the gap — a case gated on a flag runs for
 * every runtime the flag says has the capability — and the matrix was checked
 * against a real run of the four conformance suites when each row was written.
 *
 * ## When this fails, what to do
 *
 * - **"no test proves it"** — put the row id at the front of the title of the
 *   test that really proves it (`RT-SES-03: …`), or mark the cell `unverified`.
 * - **"names an id the matrix does not have"** — a row was renamed or removed.
 * - **"claims a cell the matrix says it lacks"** — somebody built it. Promote
 *   the cell.
 * - **"disagrees with the declared flag"** — the runtime's `runtime-constants.ts`
 *   and the matrix say different things. One of them is wrong.
 * - **"is stale"** — run `pnpm docs:runtime-capabilities`.
 *
 * @module services/runtimes/__tests__/runtime-capability-census
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDb } from '@dorkos/db';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import {
  HAS_CAPABILITY,
  MATRIX_RUNTIMES,
  RUNTIME_CAPABILITIES,
  renderRuntimeCapabilityMatrix,
  type EvidenceTier,
  type MatrixCell,
  type MatrixRuntime,
} from '@dorkos/test-utils/runtime-capability-matrix';
import { lex, lexWithoutComments } from '../../../../../../scripts/lib/code-only.mjs';
import { LocalSessionAttachmentStore } from '../../session/attachments/local-session-attachment-store.js';
import type { SessionAttachmentStore } from '../../session/attachments/session-attachment-store.js';
import { ClaudeCodeRuntime } from '../claude-code/claude-code-runtime.js';
import { CLAUDE_CODE_CAPABILITIES } from '../claude-code/runtime-constants.js';
import { CodexRuntime } from '../codex/codex-runtime.js';
import { CODEX_APP_SERVER_CAPABILITIES, CODEX_CAPABILITIES } from '../codex/runtime-constants.js';
import { CodexThreadMap } from '../codex/thread-map.js';
import { resolveCodexTransport } from '../codex/transport/index.js';
import { OpenCodeRuntime } from '../opencode/opencode-runtime.js';
import { OPENCODE_CAPABILITIES } from '../opencode/runtime-constants.js';
import { DOE_CAPABILITIES } from '../doe/runtime-constants.js';
import { liveCaseProblem } from './runtime-live-receipt.js';
import { TEST_MODE_CAPABILITIES } from '../test-mode/runtime-constants.js';

/** The repository root, six levels above this file. */
const ROOT = resolve(import.meta.dirname, '../../../../../..');
const REAL_ROOT = realpathSync(ROOT);

/** The shared conformance suite every runtime runs. */
const CONFORMANCE = 'packages/test-utils/src/runtime-conformance.ts';

/** The generated document. */
const DOC = 'contributing/capabilities/runtimes.md';

const runtimeDir = (runtime: MatrixRuntime) => `apps/server/src/services/runtimes/${runtime}`;

/**
 * Each runtime's declared capabilities, which flag-backed rows must agree with.
 * Codex declares per transport, so its column is what the DEFAULT transport
 * (`runtimes.codex.transport: auto`) declares. RT-MEDIA-02 uses instances because
 * the attachment store changes the declaration.
 */
const DECLARED: Readonly<Record<MatrixRuntime, RuntimeCapabilities>> = {
  'claude-code': CLAUDE_CODE_CAPABILITIES,
  codex:
    resolveCodexTransport('auto') === 'app-server'
      ? { ...CODEX_CAPABILITIES, ...CODEX_APP_SERVER_CAPABILITIES }
      : CODEX_CAPABILITIES,
  opencode: OPENCODE_CAPABILITIES,
  doe: DOE_CAPABILITIES,
  'test-mode': TEST_MODE_CAPABILITIES,
};

/**
 * Read real declarations with the same attachment-store dependency that
 * startup/runtimes.ts supplies. No session or sidecar is started here.
 */
function declaredForMedia(
  dorkHome: string,
  threadMap: CodexThreadMap,
  attachments?: SessionAttachmentStore
): Readonly<Record<MatrixRuntime, RuntimeCapabilities>> {
  const storeOptions = attachments ? { attachments } : {};
  return {
    ...DECLARED,
    'claude-code': new ClaudeCodeRuntime(dorkHome, dorkHome, attachments).getCapabilities(),
    codex: new CodexRuntime({
      threadMap,
      transport: resolveCodexTransport('auto'),
      ...storeOptions,
    }).getCapabilities(),
    opencode: new OpenCodeRuntime({
      provider: {
        getClient: async () => {
          throw new Error('Reading capability declarations must leave the sidecar stopped');
        },
        peekClient: () => null,
      },
      ...storeOptions,
    }).getCapabilities(),
  };
}

/**
 * The ids a title claims: one or more, comma separated, then a colon, at the
 * very start. An id anywhere else in a title is a mention, not a claim.
 */
const TITLE_ID_PREFIX =
  /^((?:RT-[A-Z]+-\d{2}|[CI]\d{1,2})(?:\s*,\s*(?:RT-[A-Z]+-\d{2}|[CI]\d{1,2}))*)\s*:/;

/**
 * Every runnable `it(…)`/`test(…)` title in a source text whose comments are
 * already blanked. `.skip`, `.todo` and `.only` are not coverage.
 */
function titlesIn(source: string, executableSource?: string): string[] {
  const call =
    /(?<![.\w$])(?:it|test)((?:\.\w+(?:\([^)]*\))?)*)\s*\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)/g;
  const found: string[] = [];
  for (const match of source.matchAll(call)) {
    const modifiers = match[1] ?? '';
    const title = match[3] ?? '';
    if (/\.(?:skip|todo|only)\b/.test(modifiers)) continue;
    if (executableSource !== undefined) {
      const callee = executableSource.slice(match.index, match.index + 5);
      if (
        !/^(?:it|test)\b/.test(callee) ||
        /\.(?:skipIf|runIf)\b/.test(modifiers) ||
        (match[2] === '`' && title.includes('${'))
      ) {
        continue;
      }
    }
    found.push(title);
  }
  return found;
}

/** The ids a title claims, from its prefix only. */
function idsClaimedBy(title: string): string[] {
  const prefix = TITLE_ID_PREFIX.exec(title);
  return prefix ? (prefix[1] ?? '').split(',').map((id) => id.trim()) : [];
}

/** Every `.test.ts` file under a folder, recursively, repo-relative. */
function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) found.push(...testFiles(rel));
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) found.push(rel);
  }
  return found;
}

/** Reads a file and returns its runnable titles, comments blanked first. */
function titlesOf(file: string): { titles: string[]; parseErrors: number } {
  const { code, parseErrors } = lexWithoutComments(readFileSync(join(ROOT, file), 'utf8'), file);
  return { titles: titlesIn(code), parseErrors };
}

const REFERENCE_FILES: Readonly<Record<EvidenceTier, RegExp>> = {
  U: /^apps\/server\/src\/services\/[\w.-]+(?:\/[\w.-]+)*\.test\.ts$/,
  E: /^apps\/e2e\/tests\/[\w.-]+(?:\/[\w.-]+)*\.spec\.ts$/,
  L: /^contributing\/capabilities\/runtime-evidence\/[\w-][\w.-]*\.json$/,
};

/** A receipt must resolve to its own source path inside the repository. */
function readEvidence(file: string): string | undefined {
  try {
    const target = join(REAL_ROOT, file);
    if (realpathSync(target) !== target) return undefined;
    return readFileSync(target, 'utf8');
  } catch {
    return undefined;
  }
}

/** Validate every explicit proof and ensure each E or L claim names one. */
function referenceProblems(
  rowId: string,
  runtime: MatrixRuntime,
  cell: MatrixCell,
  read = readEvidence
): string[] {
  const refs = cell.references ?? [];
  const problems: string[] = [];
  for (const tier of ['E', 'L'] as const) {
    if (cell.evidence?.includes(tier) && !refs.some((ref) => ref.tier === tier)) {
      problems.push(`no ${tier} reference`);
    }
  }
  for (const ref of refs) {
    if (!cell.evidence?.includes(ref.tier)) {
      problems.push(`${ref.file}: unclaimed ${ref.tier} reference`);
      continue;
    }
    const ownedRuntime = MATRIX_RUNTIMES.find((owner) =>
      ref.file.startsWith(`${runtimeDir(owner)}/`)
    );
    const runtimeMismatch =
      (ref.tier === 'U' && ownedRuntime !== undefined && ownedRuntime !== runtime) ||
      (ref.tier === 'E' && runtime !== 'test-mode') ||
      (ref.tier === 'L' && runtime === 'test-mode');
    if (runtimeMismatch) {
      problems.push(`${ref.file}: ${ref.tier} reference does not apply to ${runtime}`);
      continue;
    }
    if (
      !REFERENCE_FILES[ref.tier].test(ref.file) ||
      ref.file.split('/').some((segment) => segment === '.' || segment === '..') ||
      (ref.tier === 'U' && ref.file.endsWith('.binary.test.ts'))
    ) {
      problems.push(`${ref.file}: invalid ${ref.tier} source path`);
      continue;
    }
    const source = read(ref.file);
    if (source === undefined) {
      problems.push(`${ref.file}: evidence file missing`);
      continue;
    }
    if (ref.tier === 'L') {
      const problem = liveCaseProblem(source, rowId, runtime, ref);
      if (problem) problems.push(problem);
    } else {
      const { code, parseErrors } = lexWithoutComments(source, ref.file);
      const executable = lex(source, ref.file);
      const matching = titlesIn(code, executable.code).filter((title) => title === ref.title);
      if (parseErrors > 0 || executable.parseErrors > 0 || matching.length !== 1) {
        problems.push(`${ref.file}: no unique runnable test titled ${ref.title}`);
      }
    }
  }
  return problems;
}

/** Per runtime: the ids its own tests claim. */
const ownClaims = new Map<MatrixRuntime, Set<string>>();
/** Per runtime: how many titles its own tests have, for the floors. */
const ownTitleCount = new Map<MatrixRuntime, number>();
const unparsed: string[] = [];
for (const runtime of MATRIX_RUNTIMES) {
  const ids = new Set<string>();
  let count = 0;
  // Doe owns its standalone engine as well as the host adapter; both are first-party runtime tests.
  // Vendor runtimes retain their existing adapter-only floor and cannot count upstream SDK tests.
  const directories =
    runtime === 'doe' ? [runtimeDir(runtime), 'packages/doe/src'] : [runtimeDir(runtime)];
  for (const file of directories.flatMap(testFiles)) {
    const { titles, parseErrors } = titlesOf(file);
    if (parseErrors > 0) unparsed.push(file);
    count += titles.length;
    for (const title of titles) for (const id of idsClaimedBy(title)) ids.add(id);
  }
  ownClaims.set(runtime, ids);
  ownTitleCount.set(runtime, count);
}

const shared = titlesOf(CONFORMANCE);
if (shared.parseErrors > 0) unparsed.push(CONFORMANCE);
/** The ids the shared conformance suite's titles claim. */
const sharedClaims = new Set(shared.titles.flatMap(idsClaimedBy));

/** Whether a runtime's conformance file calls this conformance entry point. */
function runsSuite(
  runtime: MatrixRuntime,
  entry: 'runtimeConformance' | 'runtimeGuardConformance'
): boolean {
  const file = join(ROOT, runtimeDir(runtime), '__tests__/conformance.test.ts');
  const { code } = lexWithoutComments(readFileSync(file, 'utf8'), file);
  return new RegExp(`\\b${entry}\\s*\\(`).test(code);
}

/** Every id a test claims anywhere this census reads. */
const everyClaim = new Set([
  ...sharedClaims,
  ...[...ownClaims.values()].flatMap((ids) => [...ids]),
]);

describe('the runtime capabilities census', () => {
  it('parsed the registry and the suites, so nothing below can pass on nothing', () => {
    // Floors at roughly 90% of what was parsed when DOR-2720 landed (43 rows,
    // 68 shared titles claiming 35 ids; 2180, 362, 608 and 121 titles in the
    // four runtimes' own folders). Raising them is part of adding coverage.
    expect(RUNTIME_CAPABILITIES.length).toBeGreaterThanOrEqual(40);
    expect(shared.titles.length).toBeGreaterThanOrEqual(60);
    expect(sharedClaims.size).toBeGreaterThanOrEqual(30);
    for (const runtime of MATRIX_RUNTIMES) {
      expect({ runtime, titles: (ownTitleCount.get(runtime) ?? 0) >= 100 }).toEqual({
        runtime,
        titles: true,
      });
      expect({ runtime, runsShared: runsSuite(runtime, 'runtimeConformance') }).toEqual({
        runtime,
        runsShared: true,
      });
      // The safety-guard cases (DOR-3596): every declared guard has a proof, and a runtime that
      // declares none is held to that too, so gaining a guard means declaring it.
      expect({ runtime, runsGuards: runsSuite(runtime, 'runtimeGuardConformance') }).toEqual({
        runtime,
        runsGuards: true,
      });
    }
    expect(unparsed).toEqual([]);
  });

  it('has unique, well-formed row ids, each in its own group', () => {
    const ids = RUNTIME_CAPABILITIES.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of RUNTIME_CAPABILITIES) {
      expect(row.id).toMatch(new RegExp(`^RT-${row.group}-\\d{2}$`));
    }
  });

  it('has a test proving every cell that claims U evidence', () => {
    const unproven: string[] = [];
    for (const row of RUNTIME_CAPABILITIES) {
      const claimIds = [row.id, ...(row.conformance ?? [])];
      for (const runtime of MATRIX_RUNTIMES) {
        const cell = row.cells[runtime];
        if (!cell.evidence?.includes('U')) continue;
        // The explicit-reference census below checks the cited title directly.
        if (cell.references?.some((ref) => ref.tier === 'U')) continue;
        const own = ownClaims.get(runtime) ?? new Set<string>();
        const proven = claimIds.some(
          (id) => own.has(id) || (sharedClaims.has(id) && runsSuite(runtime, 'runtimeConformance'))
        );
        if (!proven) unproven.push(`${row.id} × ${runtime}`);
      }
    }
    expect(
      unproven,
      'These cells claim U evidence and no test that runs for that runtime has a title starting ' +
        'with the row id (or a conformance id the row lists). Retitle the test that proves it, ' +
        'or mark the cell unverified.'
    ).toEqual([]);
  });

  it('resolves explicit evidence references to the exact test or passing live case', () => {
    const problems: string[] = [];
    let references = 0;
    for (const row of RUNTIME_CAPABILITIES) {
      for (const runtime of MATRIX_RUNTIMES) {
        const cell = row.cells[runtime];
        references += cell.references?.length ?? 0;
        problems.push(
          ...referenceProblems(row.id, runtime, cell).map((p) => `${row.id} × ${runtime}: ${p}`)
        );
      }
    }
    expect(references).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('recognizes one explicit runnable title and refuses similar, inactive or duplicate titles', () => {
    const file = 'apps/server/src/services/tasks/example.test.ts';
    const read = () => `
      it('chooses the named runtime', () => {});
      it.skip('declines another runtime', () => {});
      // it('starts a turn', () => {});
      const prose = "it('looks like a test', () => {});";
      it('duplicate title', () => {});
      it('duplicate title', () => {});
    `;
    const check = (title: string) =>
      referenceProblems(
        'RT-TASK-01',
        'codex',
        { status: 'supported', evidence: ['U'], references: [{ tier: 'U', file, title }] },
        read
      );

    expect(check('chooses the named runtime')).toEqual([]);
    for (const title of [
      'chooses the named',
      'declines another runtime',
      'starts a turn',
      'looks like a test',
      'duplicate title',
    ]) {
      expect(check(title)).toEqual([`${file}: no unique runnable test titled ${title}`]);
    }
  });

  it('uses a shared witness and refuses another runtime’s private test', () => {
    const title = 'delivers the runtime turn';
    const read = () => `it('${title}', () => {});`;
    const check = (file: string) =>
      referenceProblems(
        'RT-TASK-01',
        'codex',
        { status: 'supported', evidence: ['U'], references: [{ tier: 'U', file, title }] },
        read
      );
    expect(check('apps/server/src/services/runtimes/shared/delivery.test.ts')).toEqual([]);
    const other = 'apps/server/src/services/runtimes/opencode/delivery.test.ts';
    expect(check(other)).toEqual([`${other}: U reference does not apply to codex`]);
  });

  it('requires a unique passing live case for this row, runtime and version', () => {
    const file = 'contributing/capabilities/runtime-evidence/synthetic.json';
    const cell = {
      status: 'supported',
      evidence: ['L'],
      references: [
        { tier: 'L', file, runtimeVersion: 'fixture-version', caseId: 'registered-room-runtime' },
      ],
    } as const;
    const report = {
      runtime: 'codex',
      runtimeVersion: 'fixture-version',
      revision: 'a'.repeat(40),
      source: 'live-conformance',
      mode: 'live',
      cases: [{ id: 'registered-room-runtime', capabilityId: 'RT-ROOM-01', status: 'passed' }],
    };
    const result = (receipt: unknown) =>
      referenceProblems('RT-ROOM-01', 'codex', cell, () => JSON.stringify(receipt));
    const missingCase = [`${file}: no unique passing live case registered-room-runtime for codex`];

    expect(result(report)).toEqual([]);
    expect(result({ ...report, runtimeVersion: 'other' })).toEqual([
      `${file}: expected codex fixture-version, found other`,
    ]);
    const wrongRow = [`${file}: live case registered-room-runtime does not cover RT-ROOM-01`];
    for (const capabilityId of [undefined, 'RT-ROOM-02']) {
      expect(result({ ...report, cases: [{ ...report.cases[0], capabilityId }] })).toEqual(
        wrongRow
      );
    }
    const otherRow = 'RT-ROOM-02';
    const borrowed = {
      ...cell,
      references: [{ ...cell.references[0], caseId: otherRow }],
    } as const;
    const mislabelled = { ...report, cases: [{ ...report.cases[0], id: otherRow }] };
    expect(
      referenceProblems('RT-ROOM-01', 'codex', borrowed, () => JSON.stringify(mislabelled))
    ).toEqual([`${file}: live case RT-ROOM-02 does not cover RT-ROOM-01`]);
    expect(result({ ...report, runtime: 'opencode' })).toEqual(missingCase);
    expect(result({ ...report, mode: 'free' })).toEqual(missingCase);
    expect(result({ ...report, cases: [{ id: 'different-case', status: 'passed' }] })).toEqual(
      missingCase
    );
    expect(result({ ...report, cases: [{ ...report.cases[0], status: 'skipped' }] })).toEqual(
      missingCase
    );
    expect(result({ ...report, cases: [...report.cases, ...report.cases] })).toEqual(missingCase);
    expect(referenceProblems('RT-ROOM-01', 'codex', cell, () => undefined)).toEqual([
      `${file}: evidence file missing`,
    ]);
    expect(
      referenceProblems('RT-ROOM-01', 'codex', { status: 'supported', evidence: ['L'] })
    ).toEqual(['no L reference']);
  });

  it('names no RT id the matrix does not have', () => {
    const known = new Set(RUNTIME_CAPABILITIES.map((row) => row.id));
    const unknown = [...everyClaim].filter((id) => id.startsWith('RT-') && !known.has(id));
    expect(unknown.sort(), 'A test title names a row the matrix does not have.').toEqual([]);
  });

  it('lets no runtime test claim a cell the matrix says it lacks', () => {
    const contradicted: string[] = [];
    for (const row of RUNTIME_CAPABILITIES) {
      for (const runtime of MATRIX_RUNTIMES) {
        const cell = row.cells[runtime];
        if (HAS_CAPABILITY.has(cell.status)) continue;
        if (ownClaims.get(runtime)?.has(row.id)) {
          contradicted.push(`${row.id} × ${runtime} is ${cell.status}`);
        }
      }
    }
    expect(
      contradicted,
      'A test in the runtime’s own folder claims a capability the matrix says it lacks. If it ' +
        'was built, promote the cell.'
    ).toEqual([]);
  });

  it('agrees with every runtime’s declared capabilities', () => {
    const dorkHome = mkdtempSync(join(tmpdir(), 'runtime-capability-census-'));
    const db = createDb(':memory:');
    try {
      const threadMap = new CodexThreadMap(db);
      const withStore = declaredForMedia(
        dorkHome,
        threadMap,
        new LocalSessionAttachmentStore(dorkHome)
      );
      const withoutStore = declaredForMedia(dorkHome, threadMap);
      const disagree: string[] = [];
      for (const row of RUNTIME_CAPABILITIES) {
        if (!row.flag) continue;
        const capabilities = row.id === 'RT-MEDIA-02' ? withStore : DECLARED;
        for (const runtime of MATRIX_RUNTIMES) {
          const declared = row.flag.read(capabilities[runtime]);
          const has = HAS_CAPABILITY.has(row.cells[runtime].status);
          if (declared !== has) {
            disagree.push(
              `${row.id} × ${runtime}: ${row.flag.label} is ${declared}, cell is ${row.cells[runtime].status}`
            );
          }
        }
      }
      expect(disagree, 'The matrix and runtime capability declarations disagree.').toEqual([]);
      for (const runtime of MATRIX_RUNTIMES) {
        expect(withoutStore[runtime].mediaOutput, `${runtime} without an attachment store`).toBe(
          'none'
        );
      }
    } finally {
      db.$client.close();
      rmSync(dorkHome, { recursive: true, force: true });
    }
  });

  it('says why for every cell but supported, and names a ticket for every planned one', () => {
    const missing: string[] = [];
    for (const row of RUNTIME_CAPABILITIES) {
      for (const runtime of MATRIX_RUNTIMES) {
        const cell = row.cells[runtime];
        if (cell.status !== 'supported' && !cell.reason?.trim()) {
          missing.push(`${row.id} × ${runtime}: no reason`);
        }
        if (cell.status === 'planned' && !/^DOR-\d+$/.test(cell.ticket ?? '')) {
          missing.push(`${row.id} × ${runtime}: planned with no ticket`);
        }
        if (cell.status === 'supported' && !cell.evidence?.length) {
          missing.push(`${row.id} × ${runtime}: supported with no evidence`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('is rerun when an external source used by the census changes', () => {
    // These files sit outside the server's default Turbo inputs. The cached
    // result must follow edits to the guide, title reader, receipts and specs.
    const turbo = JSON.parse(readFileSync(join(ROOT, 'turbo.json'), 'utf8')) as {
      tasks: Record<string, { inputs?: string[] }>;
    };
    const inputs = turbo.tasks['@dorkos/server#test']?.inputs;
    const browserFiles = new Set<string>();
    for (const row of RUNTIME_CAPABILITIES) {
      for (const cell of Object.values(row.cells)) {
        for (const ref of cell.references ?? []) {
          if (ref.tier === 'E') browserFiles.add(ref.file);
        }
      }
    }
    expect(inputs).toEqual(
      expect.arrayContaining([
        '$TURBO_DEFAULT$',
        `$TURBO_ROOT$/${DOC}`,
        '$TURBO_ROOT$/scripts/lib/code-only.mjs',
        ...[...browserFiles].map((file) => `$TURBO_ROOT$/${file}`),
      ])
    );
    expect(
      inputs?.some((input) =>
        [
          '$TURBO_ROOT$/contributing/**',
          '$TURBO_ROOT$/contributing/capabilities/**',
          '$TURBO_ROOT$/contributing/capabilities/runtime-evidence/**',
        ].includes(input)
      ),
      'The server test inputs must include live evidence receipts.'
    ).toBe(true);
  });

  it(`keeps ${DOC} exactly what the registry renders`, () => {
    expect(
      readFileSync(join(ROOT, DOC), 'utf8'),
      `${DOC} is stale. Run \`pnpm docs:runtime-capabilities\`.`
    ).toBe(renderRuntimeCapabilityMatrix());
  });
});
