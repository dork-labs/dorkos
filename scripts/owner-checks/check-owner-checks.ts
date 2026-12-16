/**
 * Hold the owner-checks baseline to its own rules (spec `member-checks` §11,
 * DOR-5331): every owner test in the server is named and classed, the ones
 * still to move may only go, and no entry is raised or added by hand.
 *
 * --help
 * Purpose: count every owner test in apps/server/src by resolved binding and
 *          hold each file's count to its classed entry in the baseline.
 * Runs in: `pnpm ratchet` (pre-push, through the load gate; the required
 *          `typecheck` job).
 * To fix:  a check of space data asks memberMay about a named action (spec
 *          member-checks §7.2). After removing owner tests, run
 *          `pnpm check:owner-checks -- --update`. Never raise or add an entry
 *          by hand; a new front-door, place or who-is-calling entry is a
 *          change Security reads. An `allowed` entry may move between files
 *          when the total for its class and name across all files does not grow.
 * Usage:   pnpm check:owner-checks [-- --base <ref> | --update | --root <dir> | --sites]
 * --help end
 *
 * WHY THIS EXISTS. The ESLint rule (`apps/server/eslint-rules/owner-checks.js`)
 * reads syntax only, so it cannot see a renamed import, a destructured
 * dependency, a re-export or a local alias, nor a baseline raised by hand.
 * This script builds one TypeScript program over the server's source (its
 * `tsconfig.build.json`, no emit), resolves every identifier to its
 * declaration, and counts what the rule names (the rule's own lists). It is the
 * one that writes and enforces the baseline.
 *
 * HOW IT COUNTS (§11.1):
 *   - by resolved binding: an import alias, a re-export, a `const` alias of a
 *     counted function or dependency and a destructured name count as the name
 *     they resolve to; a different function that shares a name does not;
 *   - calls and values: a call, or a reference passed as a value, is one count;
 *     imports, type positions, declarations, comments, assignment targets and
 *     literal fields are not;
 *   - an object property that hands in a dependency (a function-typed member
 *     of a counted name) counts once, unless its value already holds a counted
 *     reference, which is counted there;
 *   - a dependency counts only when it is a function: a boolean that happens
 *     to be called `isOwner` is not an owner test;
 *   - per file, per name; test files and the two exempt places are not counted.
 *
 * THE BASELINE (`apps/server/eslint-rules/owner-checks.baseline.json`), two
 * sections, each file → name → entries of `{ class, n, reason }`:
 *   - `counted`: classes `a` (a member check, to move to the predicate) and
 *     `d` (this computer's own things, to move to the computer-owner check),
 *     each with the `step` that moves it. It is empty after step G12.
 *   - `allowed`: classes `b` (front door), `c` (place), `e` (who is calling)
 *     and `definition` (the defining files and the wrapper bodies). They stay.
 *   A file's measured count for a name must equal the sum of its entries.
 *
 * WHAT FAILS (exit 1): grew (more than the entries hold); new (an owner test
 * with no entry, and so no class); stale (fewer than the entries hold, or an
 * entry for a file or name with none left: run `--update`, which lowers
 * `counted` first, then `allowed`, and never raises); raised (with `--base
 * <ref>`, an entry higher than the base's, or one the base did not have, in
 * either section, but for a move: see `raisedAgainst`).
 *
 * Exit 2 means it could not run (an unreadable baseline, a bad `--base`, a
 * program that does not build): a gate that cannot measure must not pass.
 *
 * @module scripts/owner-checks/check-owner-checks
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  DEPENDENCIES,
  DIRECTORY,
  DIRECTORY_HOMES,
  FUNCTIONS,
  FUNCTION_HOMES,
  MEMBERS,
  isExempt,
  isTestPath,
  relativeToSrc,
} from '../../apps/server/eslint-rules/owner-checks.js';
import { exitOnHelp } from '../lib/gate-help.mjs';
import {
  BASELINE_PATH,
  OwnerChecksError,
  SERVER,
  baselineAt,
  compare,
  describe,
  lowered,
  raisedAgainst,
  renamesSince,
  readBaseline,
  sortKeys,
  summary,
  writeBaseline,
} from './owner-checks-baseline.ts';

const FUNCTION_SET = new Set<string>(FUNCTIONS);
const DEPENDENCY_SET = new Set<string>([...DEPENDENCIES, ...FUNCTIONS]);
const MEMBER_TYPES: Record<string, readonly string[]> = MEMBERS;
const DIRECTORY_SET = new Set<string>(DIRECTORY);
const LITERAL_KINDS = new Set([
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
]);

/** One counted site, for `--sites` and the tests. */
export interface Site {
  /** The file, relative to `apps/server/src`. */
  file: string;
  /** Its line, from 1. */
  line: number;
  /** The counted name it resolves to. */
  name: string;
}

/** What one pass over the tree found. */
export interface Measure {
  /** `file|name` → count, for every file and name with any. */
  counts: Record<string, number>;
  /** Every site, in file and line order. */
  sites: Site[];
}

/** The program over a tree's server source, from its `tsconfig.build.json`. */
function buildProgram(root: string): ts.Program {
  const configPath = resolve(root, SERVER, 'tsconfig.build.json');
  const problems: string[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) =>
        problems.push(ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    }
  );
  if (!parsed || problems.length) {
    throw new OwnerChecksError(`cannot read ${configPath}: ${problems.join('; ') || 'no config'}`);
  }
  return ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });
}

/**
 * Count every owner test in a tree's server source.
 *
 * @param root - The tree to measure (its `apps/server`).
 */
export function measure(root: string): Measure {
  const program = buildProgram(root);
  const checker = program.getTypeChecker();
  const src = resolve(root, SERVER, 'src');
  const rootPrefix = `${resolve(root)}/`;

  // The declarations each counted function resolves to. One missing means the function moved:
  // refuse to measure, rather than let its count fall to nothing.
  const homes = new Set<ts.Node>();
  for (const [name, files] of Object.entries(FUNCTION_HOMES)) {
    for (const file of files) {
      const source = program.getSourceFile(resolve(src, file));
      const decl = source?.statements.find(
        (s) =>
          (ts.isFunctionDeclaration(s) && s.name?.text === name) ||
          (ts.isVariableStatement(s) &&
            s.declarationList.declarations.some(
              (d) => ts.isIdentifier(d.name) && d.name.text === name
            ))
      );
      if (!decl) {
        throw new OwnerChecksError(
          `${name} is no longer declared in ${SERVER}/src/${file}. Point FUNCTION_HOMES in ${SERVER}/eslint-rules/owner-checks.js at where it lives now.`
        );
      }
      if (ts.isVariableStatement(decl)) {
        for (const d of decl.declarationList.declarations) homes.add(d);
      } else homes.add(decl);
    }
  }

  const isCallable = (symbol: ts.Symbol) =>
    checker.getNonNullableType(checker.getTypeOfSymbol(symbol)).getCallSignatures().length > 0;

  const containerName = (decl: ts.Declaration): string | undefined => {
    const parent = decl.parent;
    if (parent && (ts.isClassDeclaration(parent) || ts.isInterfaceDeclaration(parent)))
      return parent.name?.text;
    if (parent && ts.isTypeLiteralNode(parent) && ts.isTypeAliasDeclaration(parent.parent))
      return parent.parent.name.text;
    return undefined;
  };

  const isMemberLike = (decl: ts.Declaration) =>
    ts.isPropertyDeclaration(decl) ||
    ts.isPropertySignature(decl) ||
    ts.isMethodDeclaration(decl) ||
    ts.isMethodSignature(decl) ||
    ts.isGetAccessor(decl) ||
    ts.isPropertyAssignment(decl) ||
    ts.isShorthandPropertyAssignment(decl);

  /** The counted name a resolved declaration stands for, if any. */
  const nameOf = (name: string, decl: ts.Declaration, symbol: ts.Symbol): string | undefined => {
    const file = decl.getSourceFile().fileName;
    if (FUNCTION_SET.has(name) && homes.has(decl)) return name;
    if (
      DEPENDENCY_SET.has(name) &&
      (isMemberLike(decl) ||
        ts.isParameter(decl) ||
        ts.isVariableDeclaration(decl) ||
        ts.isBindingElement(decl)) &&
      isCallable(symbol)
    )
      return name;
    if (Object.hasOwn(MEMBER_TYPES, name)) {
      const owner = containerName(decl);
      if (owner && MEMBER_TYPES[name]!.includes(owner)) return name;
    }
    if (DIRECTORY_SET.has(name) && isMemberLike(decl)) {
      const rel = file.startsWith(rootPrefix) ? file.slice(rootPrefix.length) : file;
      if (DIRECTORY_HOMES.some((home) => rel.startsWith(home) || rel.includes(`/${home}`)))
        return name;
    }
    return undefined;
  };

  /** Follow aliases, `const` aliases and destructured names to the counted name, if any. */
  const resolveName = (start: ts.Symbol | undefined, depth = 0): string | undefined => {
    let symbol = start;
    if (!symbol || depth > 8) return undefined;
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!decl) return undefined;
    if (
      ts.isVariableDeclaration(decl) &&
      decl.initializer &&
      ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const
    ) {
      const init = decl.initializer;
      const target = ts.isIdentifier(init)
        ? init
        : ts.isPropertyAccessExpression(init)
          ? init.name
          : undefined;
      if (target) {
        const aliased = resolveName(checker.getSymbolAtLocation(target), depth + 1);
        if (aliased) return aliased;
      }
    }
    if (ts.isBindingElement(decl)) {
      const key =
        decl.propertyName && ts.isIdentifier(decl.propertyName)
          ? decl.propertyName.text
          : ts.isIdentifier(decl.name)
            ? decl.name.text
            : undefined;
      if (key && DEPENDENCY_SET.has(key) && isCallable(symbol)) return key;
      return undefined;
    }
    return nameOf(symbol.name, decl, symbol);
  };

  const inTypeOrModuleList = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isTypeNode(p) && !ts.isExpressionWithTypeArguments(p)) return true;
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportEqualsDeclaration(p))
        return true;
      if (ts.isStatement(p) || ts.isBlock(p) || ts.isSourceFile(p)) return false;
    }
    return false;
  };

  const isDeclarationName = (n: ts.Identifier): boolean => {
    const p = n.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
    if (ts.isBindingElement(p)) return p.name === n || p.propertyName === n;
    return (
      p.name === n &&
      (ts.isFunctionDeclaration(p) ||
        ts.isFunctionExpression(p) ||
        ts.isVariableDeclaration(p) ||
        ts.isParameter(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isPropertySignature(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isMethodSignature(p) ||
        ts.isPropertyAssignment(p) ||
        ts.isGetAccessor(p) ||
        ts.isSetAccessor(p) ||
        ts.isClassDeclaration(p) ||
        ts.isInterfaceDeclaration(p) ||
        ts.isTypeAliasDeclaration(p) ||
        ts.isEnumMember(p))
    );
  };

  const isAssignmentTarget = (n: ts.Identifier): boolean => {
    const access = n.parent;
    if (!ts.isPropertyAccessExpression(access) || access.name !== n) return false;
    const b = access.parent;
    return (
      ts.isBinaryExpression(b) &&
      b.left === access &&
      b.operatorToken.kind === ts.SyntaxKind.EqualsToken
    );
  };

  /** The counted name an identifier reads as a value, if any. */
  const readName = (n: ts.Identifier): string | undefined => {
    if (isDeclarationName(n) || inTypeOrModuleList(n) || isAssignmentTarget(n)) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(n.parent)
      ? checker.getShorthandAssignmentValueSymbol(n.parent)
      : checker.getSymbolAtLocation(n);
    return resolveName(symbol);
  };

  const holdsCounted = (node: ts.Node): boolean => {
    let found = false;
    const walk = (x: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(x) && readName(x)) {
        found = true;
        return;
      }
      ts.forEachChild(x, walk);
    };
    walk(node);
    return found;
  };

  /** The dependency an object property hands in, when its value is not counted already. */
  const providedName = (n: ts.Identifier): string | undefined => {
    const p = n.parent;
    if (
      !(ts.isPropertyAssignment(p) || ts.isGetAccessor(p) || ts.isMethodDeclaration(p)) ||
      p.name !== n ||
      !ts.isObjectLiteralExpression(p.parent)
    )
      return undefined;
    const name = n.text;
    if (!DEPENDENCY_SET.has(name) && !Object.hasOwn(MEMBER_TYPES, name)) return undefined;
    if (ts.isPropertyAssignment(p) && LITERAL_KINDS.has(p.initializer.kind)) return undefined;
    const property = checker.getContextualType(p.parent)?.getProperty(name);
    const decl = property?.valueDeclaration ?? property?.declarations?.[0];
    if (!property || !decl || nameOf(name, decl, property) !== name) return undefined;
    const value = ts.isPropertyAssignment(p) ? p.initializer : p.body;
    return value && holdsCounted(value) ? undefined : name;
  };

  const counts: Record<string, number> = {};
  const sites: Site[] = [];
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile) continue;
    const rel = relativeToSrc(source.fileName, src);
    if (rel === null || isTestPath(rel) || isExempt(rel)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const name = providedName(node) ?? readName(node);
        if (name) {
          const key = `${rel}|${name}`;
          counts[key] = (counts[key] ?? 0) + 1;
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          sites.push({ file: rel, line, name });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  sites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { counts: sortKeys(counts), sites };
}

/**
 * Run the checker as the command line does, and return its exit code.
 *
 * @param argv - The arguments after the script.
 */
export function main(argv: string[]): number {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const flag = (name: string) => args.includes(name);
  const value = (name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const root = resolve(value('--root') ?? process.cwd());
  const { counts, sites } = measure(root);

  if (flag('--sites')) {
    for (const s of sites) console.log(`${s.file}:${s.line}\t${s.name}`);
    return 0;
  }

  let text: string;
  try {
    text = readFileSync(join(root, BASELINE_PATH), 'utf8');
  } catch {
    throw new OwnerChecksError(`cannot read ${BASELINE_PATH}`);
  }
  const baseline = readBaseline(text, BASELINE_PATH);

  if (flag('--update')) {
    const next = lowered(counts, baseline);
    writeBaseline(root, next);
    console.log(`owner-checks: baseline holds ${summary(next)}`);
    // Lowering never excuses growth or a new owner test; say so rather than hide it.
    const left = compare(counts, next).filter((f) => f.kind !== 'stale');
    for (const f of left) console.error(`  ${describe(f)}`);
    return left.length ? 1 : 0;
  }

  const findings = compare(counts, baseline);
  const base = value('--base');
  if (base) {
    const before = baselineAt(root, base);
    if (before) findings.push(...raisedAgainst(baseline, before, renamesSince(root, base)));
  }
  if (findings.length === 0) {
    console.log(`owner-checks: clean. ${summary(baseline)}; none added.`);
    return 0;
  }
  console.error(`owner-checks: ${findings.length} problem(s):`);
  for (const f of findings) console.error(`  ${describe(f)}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exitOnHelp(import.meta.url);
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err: unknown) {
    console.error(`owner-checks: cannot run: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}
