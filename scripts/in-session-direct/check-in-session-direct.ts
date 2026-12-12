/**
 * Count the in-session DorkOS tool calls that skip the tools port (spec
 * `computer-side-starts-alone` §5.1, C11-2b): every such call site may only go.
 *
 * --help
 * Purpose: count the places Claude Code's in-session tool calls go straight to
 *          the registry instead of through the tools port; each reason's count
 *          may only fall.
 * Runs in: `pnpm ratchet` (pre-push; the required `typecheck` job).
 * To fix:  route the call through the tools port. After removing a call site,
 *          run `pnpm check:in-session-direct -- --update`. Never raise a count.
 * Usage:   pnpm check:in-session-direct [-- --base <ref> | --update | --root <dir>]
 * --help end
 *
 * WHY THIS EXISTS. Claude Code's in-session server calls DorkOS tools through
 * the tools port, with the run its chat's turn is running now. Two kinds of
 * call cannot yet: a session whose identity is no registered agent, and a call
 * made while its chat has no live run in this process (a warm-up, a `/compact`
 * outside the dispatcher). Those go through one function,
 * `directInSessionCall(reason, ...)`, whose first argument is a string literal
 * naming why. This counts the calls to it by reason, so a new way around the
 * port cannot be added without the count rising.
 *
 * WHAT COUNTS. Every call to `directInSessionCall` in a non-test `.ts` file
 * under `apps/server/src`, read by TypeScript's parser, never matched as text.
 *
 * WHAT FAILS (exit 1):
 *   - grew:    a reason has more call sites than its baseline;
 *   - new:     a reason the baseline does not list has any;
 *   - stale:   a reason has fewer (or none) than its baseline. Run `--update`,
 *              which only lowers or removes, so the gain cannot be spent later;
 *   - unnamed: a call whose reason is not a string literal, or any other use
 *              of the name (a method-style call, an alias, a value);
 *   - escaped: a direct-path invoker (`GUARDED_INVOKERS`) used in a non-test
 *              file other than the few allowed to;
 *   - raised:  with `--base <ref>`, a count is higher than the base's or is new.
 *
 * Exit 2 means it could not run (an unreadable baseline, a bad `--base`): a
 * gate that cannot measure must not pass.
 *
 * @module scripts/in-session-direct/check-in-session-direct
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { exitOnHelp } from '../lib/gate-help.mjs';

/** The baseline, relative to the root. */
export const BASELINE_PATH = 'scripts/in-session-direct/baseline.json';

/** The function whose calls are counted. */
export const DIRECT_CALL = 'directInSessionCall';

/**
 * The invokers behind the direct path, and the only non-test files that may use
 * them (Security, C11-2b). Anywhere else, a call through one reaches the
 * registry without the run rule and without a counted reason.
 */
export const GUARDED_INVOKERS: Readonly<Record<string, readonly string[]>> = {
  // The tool set the sealed handle wraps; `in-session-tools.ts` re-exports it for tests.
  inSessionCapabilityTools: [
    'apps/server/src/startup/agent-tool-reach/in-session-tool-set.ts',
    'apps/server/src/startup/agent-tool-reach/in-session-tools.ts',
  ],
  // The one registry call: the sealed direct path, and the port's own tool source.
  invokeInSessionCapability: [
    'apps/server/src/startup/agent-tool-reach/in-session-call.ts',
    'apps/server/src/startup/agent-tool-reach/in-session-tool-set.ts',
    'apps/server/src/startup/agent-tool-reach/registry-tool-source.ts',
  ],
};

/** Test files, which are not counted. */
const TEST_FILE = /(^|\/)__tests__\/|\.(test|spec)\.tsx?$/u;

/** The baseline file: each reason's call sites when last measured. */
interface Baseline {
  /** Why the file exists and how to change it, for whoever opens it. */
  $comment: string;
  /** Reason to count; sorted. */
  reasons: Record<string, number>;
}

/** One reason the check fails. */
export interface Finding {
  /** Which rule was broken. */
  kind: 'grew' | 'new' | 'stale' | 'unnamed' | 'escaped' | 'raised';
  /** The reason, or for `unnamed` the file and line. */
  key: string;
  /** Its count now, when it has one. */
  count?: number;
  /** The number the baseline holds. */
  baseline?: number;
}

/** A thrown failure that means "could not measure", exit 2. */
export class InSessionDirectError extends Error {}

const COMMENT =
  'In-session DorkOS tool calls that skip the tools port (scripts/in-session-direct/check-in-session-direct.ts, spec computer-side-starts-alone §5.1, C11-2b). Each number is how many `directInSessionCall` sites name that reason. It may only fall. Run `pnpm check:in-session-direct -- --update` after removing some; never raise a number by hand.';

/** What one file holds: its calls by reason, and the calls with no literal reason. */
export interface FileCount {
  reasons: Record<string, number>;
  unnamed: number[];
  /** Lines that use a {@link GUARDED_INVOKERS} name in a file not allowed to. */
  escaped: number[];
}

/**
 * Whether a mention of `name` only names it: its declaration, or an import or
 * export of it under its own name.
 */
function isPlainNaming(node: ts.Identifier, parent: ts.Node, name = DIRECT_CALL): boolean {
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) {
    return (
      (parent.propertyName === undefined || parent.propertyName.text === name) &&
      parent.name.text === name
    );
  }
  return false;
}

/**
 * Count one file's calls to {@link DIRECT_CALL}. Any other use of the name
 * (a method-style call, an alias, the function passed as a value) is counted
 * as a call with no literal reason, which fails.
 *
 * @param fileName - The file, for the parser.
 * @param text - Its source.
 */
export function countCalls(fileName: string, text: string): FileCount {
  const found: FileCount = { reasons: {}, unnamed: [], escaped: [] };
  const guarded = Object.keys(GUARDED_INVOKERS).filter(
    (name) => text.includes(name) && !GUARDED_INVOKERS[name]!.includes(fileName)
  );
  if (!text.includes(DIRECT_CALL) && guarded.length === 0) return found;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && guarded.includes(node.text)) {
      // Any use but a plain declaration, import or export: a call, an alias,
      // the invoker handed on, a property read of the same name.
      if (!isPlainNaming(node, node.parent, node.text)) found.escaped.push(lineOf(node));
    }
    if (ts.isIdentifier(node) && node.text === DIRECT_CALL) {
      const parent = node.parent;
      if (ts.isCallExpression(parent) && parent.expression === node) {
        const reason = parent.arguments[0];
        if (reason && ts.isStringLiteralLike(reason)) {
          found.reasons[reason.text] = (found.reasons[reason.text] ?? 0) + 1;
        } else found.unnamed.push(lineOf(parent));
      } else if (!isPlainNaming(node, parent)) {
        // A method-style call, an alias, or the function handed on as a value:
        // each would reach the direct path without a counted, literal reason.
        found.unnamed.push(lineOf(node));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Measure every server file.
 *
 * @param root - The tree to measure.
 */
export function measure(root: string): {
  reasons: Record<string, number>;
  unnamed: string[];
  escaped: string[];
} {
  // Untracked files too, so a local run agrees with CI before `git add`.
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps/server/src/*.ts'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .split('\0')
    .filter((file, i, all) => file && !TEST_FILE.test(file) && all.indexOf(file) === i);
  const reasons: Record<string, number> = {};
  const unnamed: string[] = [];
  const escaped: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(resolve(root, file), 'utf8');
    } catch {
      continue; // deleted in the working tree
    }
    const count = countCalls(file, text);
    for (const [reason, n] of Object.entries(count.reasons))
      reasons[reason] = (reasons[reason] ?? 0) + n;
    unnamed.push(...count.unnamed.map((line) => `${file}:${line}`));
    escaped.push(...count.escaped.map((line) => `${file}:${line}`));
  }
  return { reasons: sortKeys(reasons), unnamed, escaped };
}

/**
 * Compare measured counts with the baseline.
 *
 * @param counts - What {@link measure} found, by reason.
 * @param baseline - The committed baseline's reasons.
 */
export function compare(
  counts: Record<string, number>,
  baseline: Record<string, number>
): Finding[] {
  const findings: Finding[] = [];
  for (const [key, count] of Object.entries(counts)) {
    const held = baseline[key];
    if (held === undefined) findings.push({ kind: 'new', key, count });
    else if (count > held) findings.push({ kind: 'grew', key, count, baseline: held });
    else if (count < held) findings.push({ kind: 'stale', key, count, baseline: held });
  }
  for (const [key, held] of Object.entries(baseline)) {
    if (!(key in counts)) findings.push({ kind: 'stale', key, baseline: held });
  }
  return findings;
}

/**
 * The baseline after `--update`: every count lowered, reasons at zero removed,
 * nothing raised and nothing added.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline's reasons.
 */
export function lowered(
  counts: Record<string, number>,
  baseline: Record<string, number>
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [key, held] of Object.entries(baseline)) {
    const count = counts[key];
    if (count !== undefined) next[key] = Math.min(held, count);
  }
  return sortKeys(next);
}

/**
 * One line a person can act on.
 *
 * @param f - The finding.
 */
export function describe(f: Finding): string {
  switch (f.kind) {
    case 'grew':
      return `${f.key}: ${f.count} calls skip the tools port (baseline ${f.baseline}). Call through the port instead.`;
    case 'new':
      return `${f.key}: ${f.count} calls skip the tools port for a reason the baseline does not list. Call through the port instead.`;
    case 'stale':
      return f.count === undefined
        ? `${f.key}: no calls left. Run \`pnpm check:in-session-direct -- --update\` to drop it.`
        : `${f.key}: down to ${f.count} (baseline ${f.baseline}). Run \`pnpm check:in-session-direct -- --update\` to lock that in.`;
    case 'unnamed':
      return `${f.key}: ${DIRECT_CALL} is used other than as a direct call with a string-literal reason. Call it by name with the reason.`;
    case 'escaped':
      return `${f.key}: a direct-path invoker (${Object.keys(GUARDED_INVOKERS).join(', ')}) is used outside the files allowed to. Call through the tools port, or through ${DIRECT_CALL} with a reason.`;
    case 'raised':
      return f.baseline === undefined
        ? `${f.key}: added to the baseline at ${f.count}. The baseline is never added to by hand.`
        : `${f.key}: baseline raised from ${f.baseline} to ${f.count}. The baseline only goes down.`;
  }
}

function sortKeys(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

function readBaseline(text: string, where: string): Record<string, number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InSessionDirectError(`${where} is not valid JSON`);
  }
  const reasons = (parsed as Partial<Baseline>)?.reasons;
  if (!reasons || typeof reasons !== 'object') {
    throw new InSessionDirectError(`${where} has no reasons map`);
  }
  for (const [key, n] of Object.entries(reasons)) {
    if (!Number.isInteger(n) || (n as number) < 1) {
      throw new InSessionDirectError(`${where}: ${key} must be a whole number above zero`);
    }
  }
  return reasons as Record<string, number>;
}

/** The baseline at `ref`, or `null` when that tree had none. */
function baselineAt(root: string, ref: string): Record<string, number> | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
  } catch {
    throw new InSessionDirectError(`--base ${ref} is not a commit this checkout has`);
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
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const root = resolve(value('--root') ?? process.cwd());
  const { reasons, unnamed, escaped } = measure(root);
  const total = Object.values(reasons).reduce((a, b) => a + b, 0);
  let text: string;
  try {
    text = readFileSync(join(root, BASELINE_PATH), 'utf8');
  } catch {
    throw new InSessionDirectError(`cannot read ${BASELINE_PATH}`);
  }
  const baseline = readBaseline(text, BASELINE_PATH);
  const findings: Finding[] = [
    ...unnamed.map((key): Finding => ({ kind: 'unnamed', key })),
    ...escaped.map((key): Finding => ({ kind: 'escaped', key })),
  ];

  if (argv.includes('--update')) {
    const next = lowered(reasons, baseline);
    writeFileSync(
      join(root, BASELINE_PATH),
      `${JSON.stringify({ $comment: COMMENT, reasons: next }, null, 2)}\n`
    );
    console.log(`in-session-direct: baseline holds ${Object.keys(next).length} reason(s)`);
    findings.push(...compare(reasons, next).filter((f) => f.kind !== 'stale'));
    for (const f of findings) console.error(`  ${describe(f)}`);
    return findings.length ? 1 : 0;
  }

  findings.push(...compare(reasons, baseline));
  const base = value('--base');
  const before = base ? baselineAt(root, base) : null;
  if (before) {
    for (const [key, held] of Object.entries(baseline)) {
      if (before[key] === undefined) findings.push({ kind: 'raised', key, count: held });
      else if (held > before[key])
        findings.push({ kind: 'raised', key, count: held, baseline: before[key] });
    }
  }
  if (findings.length === 0) {
    console.log(`in-session-direct: clean. ${total} call(s) skip the tools port, none added.`);
    return 0;
  }
  console.error(`in-session-direct: ${findings.length} problem(s):`);
  for (const f of findings) console.error(`  ${describe(f)}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exitOnHelp(import.meta.url);
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err: unknown) {
    console.error(
      `in-session-direct: cannot run: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(2);
  }
}
