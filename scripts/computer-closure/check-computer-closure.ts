/**
 * Hold the computer side's import closure to a baseline that may only fall
 * (spec `computer-side-starts-alone` §7.4 and §9 row C23, DOR-5158): starting
 * from the computer side's roots, count every file reached by relative value
 * imports, and how many of them are space-side, under `services/core/auth/`
 * and under `routes/`.
 *
 * --help
 * Purpose: hold the computer side's import closure to its baseline: the files
 *          it reaches, and its space-side, core/auth and routes/ files, only fall.
 * Runs in: `pnpm ratchet` (pre-push; the required `typecheck` job).
 * To fix:  cut the import chain that pulled the new file in. After a drop, run
 *          `pnpm check:computer-closure -- --update`. Never raise a number.
 * Usage:   pnpm check:computer-closure [-- --base <ref> | --update | --init | --root <dir>]
 * --help end
 *
 * WHY THIS EXISTS. C23 builds a computer-only entry whose import graph holds no
 * space-side code, no `core/auth` and no `routes/` (I1). Its own test (§7.4)
 * comes with C23. Until then this ratchet measures the closure of the files the
 * computer entry will start from, so each seam step can only shrink it.
 *
 * WHAT COUNTS. From each root in {@link ROOTS}, every relative specifier of a
 * value import is followed: `import … from`, a bare `import '…'`, `export … from`
 * and a literal `import('…')`. `import type`, `export type` and an import whose
 * named bindings are all `type` are skipped, since TypeScript erases them (the
 * server does not set `verbatimModuleSyntax`). Package imports are not followed.
 * A specifier resolves to a `.ts` or `.tsx` file (`.js` swapped, or `/index`).
 * The side of a file is the computer wall's classifier (`sides.json`).
 *
 * WHAT FAILS (exit 1): a number above the baseline; with `--base <ref>`, a
 * baseline number above the base's. A number below the baseline passes with a
 * note to run `--update`, which only lowers. Exit 2 means it could not run (a
 * root is gone, an unreadable baseline, a bad `--base`).
 *
 * @module scripts/computer-closure/check-computer-closure
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { inServices, sideOf } from '../../apps/server/eslint-rules/computer-wall.js';
import { exitOnHelp } from '../lib/gate-help.mjs';

/** Where the baseline lives, relative to the root. */
export const BASELINE_PATH = 'scripts/computer-closure/baseline.json';

/** The computer side's roots, relative to the root: the computer entry and its step first (C23a). */
const ROOTS = [
  'apps/server/src/computer-entry.ts',
  'apps/server/src/startup/compose/computer.ts',
  'apps/server/src/services/session/turn-port/computer-turn-port.ts',
  'apps/server/src/services/runtimes/connector-mcp/listener.ts',
] as const;

/** The numbers held, in the order a person reads them. */
const COLUMNS = ['files', 'space', 'coreAuth', 'routes'] as const;

/** One of the numbers held. */
export type Column = (typeof COLUMNS)[number];

/** The closure's four numbers. */
export type Counts = Record<Column, number>;

/** One reason the check fails or notes. */
export interface Finding {
  /** Rose past the baseline, dropped below it, or raised in the baseline against its base. */
  kind: 'grew' | 'dropped' | 'raised';
  /** Which number. */
  column: Column;
  /** The number now (for `raised`, the baseline's). */
  count: number;
  /** The number it is held against. */
  baseline: number;
}

/** A thrown failure that means "could not measure", exit 2. */
class ComputerClosureError extends Error {}

const COMMENT =
  'The computer side import closure (scripts/computer-closure/check-computer-closure.ts, spec computer-side-starts-alone §7.4, C23, DOR-5158). From the roots in the script, following relative value imports: files, every file reached; space, those on the space side of apps/server/eslint-rules/sides.json; coreAuth, those under services/core/auth/; routes, those under src/routes/. Each may only fall. Run `pnpm check:computer-closure -- --update` after a drop; never raise a number by hand.';

const SERVER_SRC = 'apps/server/src';

/**
 * The relative specifiers of a file's value imports.
 *
 * @param fileName - The file's name, for the parser.
 * @param text - Its source.
 */
export function valueSpecifiers(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  const add = (node: ts.Expression | undefined) => {
    if (node && ts.isStringLiteralLike(node) && node.text.startsWith('.')) found.push(node.text);
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings;
      const allTypes =
        clause !== undefined &&
        !clause.name &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((e) => e.isTypeOnly);
      if (!allTypes) add(statement.moduleSpecifier);
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const clause = statement.exportClause;
      const allTypes =
        clause !== undefined &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((e) => e.isTypeOnly);
      if (!allTypes) add(statement.moduleSpecifier);
    }
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * The `.ts` or `.tsx` file a relative specifier names, or `null` when none does.
 *
 * @param from - The importing file, absolute.
 * @param specifier - The specifier, as written.
 */
function resolveSpecifier(from: string, specifier: string): string | null {
  const target = resolve(dirname(from), specifier);
  const bare = target.replace(/\.(?:[cm]?js|jsx)$/u, '');
  const candidates = [
    ...(/\.(?:ts|tsx)$/u.test(target) ? [target] : []),
    `${bare}.ts`,
    `${bare}.tsx`,
    join(target, 'index.ts'),
    join(target, 'index.tsx'),
  ];
  return candidates.find(isFile) ?? null;
}

/**
 * Every file the roots reach, absolute and sorted, roots included.
 *
 * @param roots - Absolute paths of the roots.
 */
function closure(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of valueSpecifiers(file, readFileSync(file, 'utf8'))) {
      const next = resolveSpecifier(file, specifier);
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return [...seen].sort();
}

/**
 * The four numbers for a set of files.
 *
 * @param root - The tree the files are in.
 * @param files - Absolute paths.
 */
function countClosure(root: string, files: readonly string[]): Counts {
  const counts: Counts = { files: files.length, space: 0, coreAuth: 0, routes: 0 };
  for (const file of files) {
    if (sideOf(file) === 'space') counts.space += 1;
    const inSvc = inServices(file);
    if (inSvc === 'core/auth' || inSvc?.startsWith('core/auth/')) counts.coreAuth += 1;
    const rel = relative(join(root, SERVER_SRC), file).split(sep).join('/');
    if (rel.startsWith('routes/')) counts.routes += 1;
  }
  return counts;
}

/**
 * Measure the closure of {@link ROOTS} in a tree.
 *
 * @param root - The tree to measure.
 */
export function measure(root: string): Counts {
  const roots = ROOTS.map((r) => join(root, r));
  const missing = ROOTS.filter((r) => !isFile(join(root, r)));
  if (missing.length > 0)
    throw new ComputerClosureError(
      `root ${missing.join(', ')} is gone; name its new path in ROOTS`
    );
  return countClosure(root, closure(roots));
}

/**
 * Compare measured numbers with the baseline.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline's numbers.
 */
function compare(counts: Counts, baseline: Counts): Finding[] {
  const findings: Finding[] = [];
  for (const column of COLUMNS) {
    const count = counts[column];
    const held = baseline[column];
    if (count > held) findings.push({ kind: 'grew', column, count, baseline: held });
    else if (count < held) findings.push({ kind: 'dropped', column, count, baseline: held });
  }
  return findings;
}

/**
 * Numbers the baseline raised against its base.
 *
 * @param current - The baseline on this tree.
 * @param base - The baseline on the base tree.
 */
function raisedAgainst(current: Counts, base: Counts): Finding[] {
  return COLUMNS.filter((c) => current[c] > base[c]).map((column) => ({
    kind: 'raised' as const,
    column,
    count: current[column],
    baseline: base[column],
  }));
}

/**
 * The check's verdict: a rise or a raised baseline fails; a drop is only a note.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline's numbers.
 * @param base - The baseline on the `--base` tree, or `null` for none.
 */
export function judge(
  counts: Counts,
  baseline: Counts,
  base: Counts | null
): { failures: Finding[]; notes: Finding[] } {
  const findings = [...compare(counts, baseline), ...(base ? raisedAgainst(baseline, base) : [])];
  return {
    failures: findings.filter((f) => f.kind !== 'dropped'),
    notes: findings.filter((f) => f.kind === 'dropped'),
  };
}

/**
 * The baseline after `--update`: each number lowered to its count, never raised.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline's numbers.
 */
export function lowered(counts: Counts, baseline: Counts): Counts {
  return Object.fromEntries(COLUMNS.map((c) => [c, Math.min(counts[c], baseline[c])])) as Counts;
}

/**
 * One line a person can act on.
 *
 * @param f - The finding.
 */
export function describe(f: Finding): string {
  switch (f.kind) {
    case 'grew':
      return `${f.column} ${f.count} (baseline ${f.baseline}). A new import pulled more into the computer side; reach the space side through a port.`;
    case 'dropped':
      return `${f.column} down to ${f.count} (baseline ${f.baseline}). Run \`pnpm check:computer-closure -- --update\` to lock that in.`;
    case 'raised':
      return `${f.column} raised from ${f.baseline} to ${f.count} in the baseline. The baseline only goes down.`;
  }
}

/**
 * The numbers as a person reads them.
 *
 * @param counts - Measured or baselined numbers.
 */
function summary(counts: Counts): string {
  return COLUMNS.map((c) => `${c} ${counts[c]}`).join(', ');
}

/**
 * Read a baseline file's numbers.
 *
 * @param text - The file's text.
 * @param where - Its name, for an error.
 */
export function readBaseline(text: string, where: string): Counts {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ComputerClosureError(`${where} is not valid JSON`);
  }
  const counts = (parsed as { counts?: Record<string, unknown> })?.counts;
  const whole = COLUMNS.every((c) => Number.isInteger(counts?.[c]) && (counts?.[c] as number) >= 0);
  if (!counts || !whole)
    throw new ComputerClosureError(
      `${where} must hold counts.${COLUMNS.join(', ')} as whole numbers`
    );
  return Object.fromEntries(COLUMNS.map((c) => [c, counts[c]])) as Counts;
}

function writeBaseline(root: string, counts: Counts): void {
  const body = { $comment: COMMENT, counts };
  writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(body, null, 2)}\n`);
}

/** The baseline at `ref`, or `null` when that tree had none. */
function baselineAt(root: string, ref: string): Counts | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
  } catch {
    throw new ComputerClosureError(`--base ${ref} is not a commit this checkout has`);
  }
  let text: string;
  try {
    text = execFileSync('git', ['show', `${ref}:${BASELINE_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
  return readBaseline(text, `${BASELINE_PATH} at ${ref}`);
}

function main(argv: string[]): number {
  const flag = (name: string) => argv.includes(name);
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const root = resolve(value('--root') ?? process.cwd());
  const counts = measure(root);

  if (flag('--init')) {
    writeBaseline(root, counts);
    console.log(`computer-closure: wrote ${summary(counts)}`);
    return 0;
  }

  let text: string;
  try {
    text = readFileSync(join(root, BASELINE_PATH), 'utf8');
  } catch {
    throw new ComputerClosureError(`cannot read ${BASELINE_PATH}`);
  }
  const baseline = readBaseline(text, BASELINE_PATH);

  if (flag('--update')) {
    const next = lowered(counts, baseline);
    writeBaseline(root, next);
    console.log(`computer-closure: baseline holds ${summary(next)}`);
    const grew = compare(counts, next).filter((f) => f.kind === 'grew');
    for (const f of grew) console.error(`  ${describe(f)}`);
    return grew.length ? 1 : 0;
  }

  const base = value('--base');
  const { failures, notes } = judge(counts, baseline, base ? baselineAt(root, base) : null);

  if (failures.length === 0) {
    console.log(`computer-closure: clean. ${summary(counts)}.`);
    for (const f of notes) console.log(`  ${describe(f)}`);
    return 0;
  }
  console.error(`computer-closure: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  ${describe(f)}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exitOnHelp(import.meta.url);
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err: unknown) {
    console.error(
      `computer-closure: cannot run: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(2);
  }
}
