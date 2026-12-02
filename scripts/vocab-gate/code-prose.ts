/**
 * The vocab gate's code-prose scope (DOR-5598): retired words in the prose
 * that lives INSIDE source code, where {@link scanSource}'s copy walk never
 * looks on purpose.
 *
 * Copy a person reads is the gate's main job, and comments, TSDoc and test
 * titles are not copy. But they are prose the next contributor reads and
 * copies from: a comment that says "a device on the same Wi-Fi" teaches the
 * old, wrong model (a wired cable and Tailscale reach the computer too) to
 * whoever writes the next string. So a few waves (see {@link CODE_PROSE_WAVES})
 * also cover:
 *
 *   - every comment, line or block, TSDoc included;
 *   - the title of a test: the first argument to `describe`, `it`, `test`,
 *     `suite` or `bench`, through `.each(...)`, `.skip`, `.only` and friends.
 *
 * Names stay as they are. The rename of identifiers, files, config keys and
 * wire values is separate work, so this scope never fires on:
 *
 *   - anything inside backticks: write "`allowFromWifi` decides network
 *     access", not "allowFromWifi decides Wi-Fi access";
 *   - a word that is part of a longer name: `allowFromWifi`,
 *     `WIFI_REFUSED_ROUTES`, `wifi-reach.baseline.json`, `lib/wifi-level`.
 *     A letter, digit, `_` or `$` beside the word joins it to a name, and so
 *     does `-`, `.` or `/` with a letter or digit on its far side.
 *
 * That second rule is also its gap: prose that joins the word to another
 * ("LAN/Wi-Fi", "Wi-Fi-only") reads as a name and passes. A genuine Wi-Fi
 * reference (a phone's Wi-Fi settings) is a scoped, reasoned entry in
 * `allowlist.json`, the same as for copy.
 *
 * @module scripts/vocab-gate/code-prose
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import type { BannedTerm, Violation } from '../check-vocab-gate.js';

/** The waves this scope enforces. Wave 8 ("Wi-Fi", DOR-5135) is the only one so far. */
export const CODE_PROSE_WAVES = new Set(['wave-8']);

/** The workspace folders scanned: `src` under every app and package. */
const CODE_PROSE_PARENTS = ['apps', 'packages'];

/** Path segments never scanned: installs, builds, dev data and generated code. */
const EXCLUDED_SEGMENTS = ['/node_modules/', '/dist/', '/.temp/', '/build/', '/generated/'];

const SOURCE_FILE = /\.(c|m)?tsx?$|\.(c|m)?jsx?$/;

/** The test functions whose first argument is a title. */
const TEST_FUNCTIONS = new Set(['describe', 'it', 'test', 'suite', 'bench']);

/** Blank every backticked span, keeping columns, so a named identifier never fires. */
function blankBackticks(text: string): string {
  return text.replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length));
}

/**
 * A matcher for `term` as a word on its own, never as part of a name.
 *
 * @param term - A banned term, matched without regard to case.
 */
export function proseMatcher(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w$]|[\\w$][-./])${escaped}(?![\\w$]|[-./][\\w$])`, 'gi');
}

/** The name a test call starts from: `it` in `it.each(rows)('title')`, or undefined. */
function rootCallee(expr: ts.Expression): string | undefined {
  let current: ts.Expression = expr;
  for (;;) {
    if (ts.isIdentifier(current)) return current.text;
    if (ts.isPropertyAccessExpression(current)) current = current.expression;
    else if (ts.isCallExpression(current)) current = current.expression;
    else if (ts.isTaggedTemplateExpression(current)) current = current.tag;
    else return undefined;
  }
}

/** The literal text of a test title argument, or undefined when it is not a literal. */
function titleText(arg: ts.Expression | undefined): string | undefined {
  if (arg === undefined) return undefined;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  if (ts.isTemplateExpression(arg)) {
    return [arg.head.text, ...arg.templateSpans.map((s) => s.literal.text)].join(' ');
  }
  return undefined;
}

/** Every comment in the file, once each, as its start offset and text. */
function comments(source: ts.SourceFile): { pos: number; text: string }[] {
  const text = source.getFullText();
  const seen = new Map<number, string>();
  const take = (ranges: ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) seen.set(r.pos, text.slice(r.pos, r.end));
  };
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstToken && node.kind <= ts.SyntaxKind.LastToken) {
      take(ts.getLeadingCommentRanges(text, node.pos));
      take(ts.getTrailingCommentRanges(text, node.end));
      return;
    }
    if (ts.isJsxText(node)) return; // `//` inside JSX text is text, not a comment.
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  take(ts.getLeadingCommentRanges(text, source.endOfFileToken.pos));
  return [...seen].map(([pos, body]) => ({ pos, text: body }));
}

/** Every literal test title in the file, as its start offset and text. */
function testTitles(source: ts.SourceFile): { pos: number; text: string }[] {
  const titles: { pos: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = rootCallee(node.expression);
      const title = titleText(node.arguments[0]);
      if (name !== undefined && TEST_FUNCTIONS.has(name) && title !== undefined) {
        titles.push({ pos: node.arguments[0]!.getStart(source), text: title });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return titles;
}

/**
 * Find banned terms in a file's comments and test titles.
 *
 * @param filePath - Repo-relative path, used for reporting and the JSX check.
 * @param text - The file's contents.
 * @param terms - Banned terms, already narrowed to {@link CODE_PROSE_WAVES}.
 */
export function scanCodeProse(filePath: string, text: string, terms: BannedTerm[]): Violation[] {
  if (terms.length === 0) return [];
  const kind = /x$/.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
  const violations: Violation[] = [];
  for (const piece of [...comments(source), ...testTitles(source)]) {
    const prose = blankBackticks(piece.text);
    for (const t of terms) {
      for (const m of prose.matchAll(proseMatcher(t.term))) {
        const at = source.getLineAndCharacterOfPosition(piece.pos + m.index);
        const lineText = text.split('\n')[at.line] ?? '';
        violations.push({
          file: filePath,
          line: at.line + 1,
          column: at.character + 1,
          term: t.term,
          wave: t.wave,
          issue: t.issue,
          snippet: lineText.trim().slice(0, 140),
        });
      }
    }
  }
  return violations;
}

/** `apps/<name>/src` and `packages/<name>/src`, for every one that exists. */
export function codeProseRoots(repoRoot: string): string[] {
  return CODE_PROSE_PARENTS.flatMap((parent) => {
    let names: string[];
    try {
      names = readdirSync(join(repoRoot, parent));
    } catch {
      return [];
    }
    return names
      .map((name) => `${parent}/${name}/src`)
      .filter((root) => statSync(join(repoRoot, root), { throwIfNoEntry: false })?.isDirectory());
  });
}

/**
 * Scan every source file under `roots`, tests included, for banned terms in
 * comments and test titles. Only files whose text holds a term are parsed.
 *
 * @param repoRoot - Repo root the roots are relative to.
 * @param roots - Repo-relative folders to scan.
 * @param terms - Every banned term; this filters to {@link CODE_PROSE_WAVES}.
 * @param allowed - Whether a violation is covered by the allowlist.
 */
export function runCodeProseScan(
  repoRoot: string,
  roots: string[],
  terms: BannedTerm[],
  allowed: (v: Violation) => boolean
): Violation[] {
  const scoped = terms.filter((t) => CODE_PROSE_WAVES.has(t.wave));
  const quick = new RegExp(scoped.map((t) => proseMatcher(t.term).source).join('|'), 'i');
  const violations: Violation[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      const relPath = relative(repoRoot, full).split(sep).join('/');
      if (EXCLUDED_SEGMENTS.some((seg) => `/${relPath}/`.includes(seg))) continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry)) {
        const text = readFileSync(full, 'utf8');
        if (!quick.test(text)) continue;
        violations.push(...scanCodeProse(relPath, text, scoped).filter((v) => !allowed(v)));
      }
    }
  };
  if (scoped.length > 0) for (const root of roots) walk(join(repoRoot, root));
  return violations;
}
