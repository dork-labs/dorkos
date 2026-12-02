/**
 * The anchored-edit runner the G8a codemods share (member checks, DOR-5150): PR 3's reads
 * (`g8a-room-viewer-reads.ts`) and PR 4's writes (`g8a-room-viewer-writes.ts`). Each script
 * names what it converts; this module does the work both need:
 *
 * - **Text edits** from a snippets file (format: `g8a-room-viewer-reads.edits.ts`), each anchored
 *   on code and skipped once applied, so a re-run changes nothing.
 * - **A typed pass** over the server program: every call to a named method is handed to the
 *   script's own rule, which answers the edits for that call. The harness's owner author becomes
 *   the harness's owner viewer, bound beside it, so a test keeps its length.
 * - **Prettier** over every file it touched, and a report: a call no rule could convert is
 *   printed for a hand edit, and an anchor that is gone fails the run (exit 1).
 *
 * @module scripts/codemods/g8a-room-viewer-runner
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';
import type { Snippet } from './g8a-room-viewer-reads.edits.ts';

/** The repository root. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** The server package. */
export const SERVER = join(ROOT, 'apps/server');
/** The test helper that makes a viewer for an author id. */
export const VIEWERS_HELPER = join(SERVER, 'src/services/rooms/__tests__/room-viewers.ts');

/** One text edit: replace `start..end` with `text`. */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The files a run touched, the anchors it missed, and the calls left for a hand edit. */
export const touched = new Set<string>();
export const problems: string[] = [];
export const leftovers: string[] = [];

/** Read a file. */
export function read(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Write a file when its text changed, and remember it for Prettier. */
export function write(path: string, text: string): void {
  if (read(path) === text) return;
  writeFileSync(path, text);
  touched.add(path);
}

/** Apply text edits (start, end, replacement), last first. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = text;
  let last = Number.POSITIVE_INFINITY;
  for (const edit of sorted) {
    if (edit.end > last) continue; // overlapping: the outer one already covers it
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    last = edit.start;
  }
  return out;
}

// --- Text edits ---------------------------------------------------------------------------

/** Text without whitespace or trailing commas, to know an edit Prettier has reflowed since. */
function squash(text: string): string {
  return text.replace(/\s+/g, '').replace(/,(?=[}\])]|$)/g, '');
}

/**
 * Apply one snippet. Applied already (perhaps reflowed by Prettier since) is skipped; an
 * anchor that is missing or found more than once is a problem.
 */
export function applySnippet(snippet: Snippet): void {
  const path = join(ROOT, snippet.file);
  if (snippet.mode === 'new') {
    if (!existsSync(path)) {
      writeFileSync(path, snippet.to);
      touched.add(path);
    } else if (read(path) !== snippet.to) {
      if (squash(read(path)) !== squash(snippet.to)) {
        problems.push(`${snippet.file}: exists and differs from the snippet`);
      }
    }
    return;
  }
  if (!existsSync(path)) {
    problems.push(`${snippet.file}: missing`);
    return;
  }
  const text = read(path);
  const count = text.split(snippet.from).length - 1;
  // An edit that only removes text is applied once its text is gone.
  if (snippet.to === '' ? count === 0 : squash(text).includes(squash(snippet.to))) return;
  if (snippet.mode === 'all' ? count === 0 : count !== 1) {
    problems.push(
      `${snippet.file}: anchor found ${count} times: ${JSON.stringify(snippet.from.slice(0, 90))}`
    );
    return;
  }
  write(path, text.split(snippet.from).join(snippet.to));
}

// --- The typed pass -----------------------------------------------------------------------

/** Whether a path is a test or a test's support file. */
export function isTest(path: string): boolean {
  return /\/__tests__\/|\.test\.ts$/.test(path);
}

/** A string, or a union of strings: an author id. */
export function isStringy(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((t) => isStringy(t));
  return (type.flags & ts.TypeFlags.StringLike) !== 0;
}

/** A receiver the helper may read twice without a second effect: names, property reads, `getRoomService()`. */
export function isPlainReceiver(node: ts.Expression): boolean {
  if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isPropertyAccessExpression(node)) return isPlainReceiver(node.expression);
  if (ts.isParenthesizedExpression(node)) return isPlainReceiver(node.expression);
  if (ts.isNonNullExpression(node)) return isPlainReceiver(node.expression);
  if (ts.isCallExpression(node) && node.arguments.length === 0) {
    return (
      ts.isIdentifier(node.expression) &&
      /^(getRoomService|rooms|service)$/.test(node.expression.text)
    );
  }
  return false;
}

function importSpecifier(fromFile: string, target: string): string {
  let spec = relative(dirname(fromFile), target).replace(/\.ts$/, '.js');
  if (!spec.startsWith('.')) spec = `./${spec}`;
  return spec;
}

/**
 * Import a helper of `room-viewers.ts` (`viewerOf` by default), once: into the file's value
 * import from the room test harness, which re-exports it, or else as its own import of the
 * helper after the last import.
 */
export function withViewerImport(path: string, text: string, name = 'viewerOf'): string {
  if (new RegExp(`\\bimport\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from`).test(text)) return text;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const harness = imports.find((node) => {
    const spec = (node.moduleSpecifier as ts.StringLiteral).text;
    const bindings = node.importClause?.namedBindings;
    return (
      (spec.endsWith('/room-test-harness.js') || spec.endsWith('/room-viewers.js')) &&
      !node.importClause?.isTypeOnly &&
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0
    );
  });
  if (harness) {
    const bindings = harness.importClause!.namedBindings as ts.NamedImports;
    const last = bindings.elements[bindings.elements.length - 1]!;
    return `${text.slice(0, last.getEnd())}, ${name}${text.slice(last.getEnd())}`;
  }
  const after = imports.length ? imports[imports.length - 1]!.getEnd() : 0;
  const line = `import { ${name} } from '${importSpecifier(path, VIEWERS_HELPER)}';`;
  return after === 0 ? `${line}\n${text}` : `${text.slice(0, after)}\n${line}${text.slice(after)}`;
}

/** The methods a typed pass converts: by file (from the server's `src/`), class and name. */
export interface MethodSet {
  readonly file: string;
  readonly className: string;
  readonly methods: readonly string[];
}

/** What a rule is handed for one call to a converted method. */
export interface CallSite {
  readonly checker: ts.TypeChecker;
  readonly sf: ts.SourceFile;
  /** The file, from the repository root. */
  readonly rel: string;
  readonly call: ts.CallExpression;
  /** `Class.method`. */
  readonly method: string;
  /** The call's receiver, as written. */
  readonly receiver: ts.Expression;
  /** The line before the call's first line, to see a `@ts-expect-error`. */
  readonly lineBefore: (node: ts.Node) => string;
  /**
   * The viewer for an author id expression, written so the call keeps its length when it can:
   * the harness's owner viewer for the harness's owner author (bound beside it), else
   * `viewerOf(<receiver>, <id>)` in a test, or with `byId` (a receiver with no author registry,
   * a stub) `viewerOfId(<id>)`. `null` when nothing fits (production, or a receiver the helper
   * cannot read twice).
   */
  readonly viewerFor: (id: ts.Expression, opts?: { byId?: boolean }) => string | null;
}

/** A rule: the edits for one call, or `null` when the call needs none. Push to `leftovers` to refuse. */
export type CallRule = (site: CallSite) => TextEdit[] | null;

/**
 * Run a typed pass: load the server program, hand each call to a converted method to `rule`,
 * and write the edits, with the owner bindings and the `viewerOf` import they need.
 *
 * @param sets - The methods to find.
 * @param rule - The edits for one call.
 */
export function convertTypedCalls(sets: readonly MethodSet[], rule: CallRule): void {
  const config = ts.readConfigFile(join(SERVER, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, SERVER);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const checker = program.getTypeChecker();
  const decls = new Map<ts.Node, string>();
  for (const set of sets) {
    const source = program.getSourceFile(join(SERVER, 'src', set.file));
    if (!source) throw new Error(`${set.file} is not in the server program`);
    let found = 0;
    source.forEachChild((node) => {
      if (!ts.isClassDeclaration(node) || node.name?.text !== set.className) return;
      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
        if (!set.methods.includes(member.name.text)) continue;
        decls.set(member, `${set.className}.${member.name.text}`);
        found += 1;
      }
    });
    if (found !== set.methods.length) {
      problems.push(`${set.file}: ${set.className} lacks a method of ${set.methods.join(', ')}`);
    }
  }
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(`${SERVER}/src/`)) continue;
    const rel = relative(ROOT, sf.fileName);
    const edits: TextEdit[] = [];
    const lines = sf.text.split('\n');
    const ownerBindings = new Map<ts.ObjectBindingPattern, string>();
    const ownerLets = new Map<
      ts.VariableStatement,
      { name: string; assigns: ts.ObjectLiteralExpression[] }
    >();
    const ownerName = /\bviewer\b/.test(sf.text) ? 'ownerViewer' : 'viewer';
    const helpers = new Set<string>();
    const lineBefore = (node: ts.Node) =>
      lines[sf.getLineAndCharacterOfPosition(node.getStart(sf)).line - 1] ?? '';
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const access = node.expression;
        const symbol = checker.getSymbolAtLocation(access.name);
        const decl = symbol?.declarations?.find((d) => decls.has(d));
        if (decl) {
          const viewerFor = (id: ts.Expression, opts: { byId?: boolean } = {}) => {
            const owner = isTest(sf.fileName) ? harnessOwner(checker, sf, id, ownerName) : null;
            if (owner !== null) {
              if (owner.pattern) ownerBindings.set(owner.pattern, owner.text);
              if (owner.let) {
                ownerLets.set(owner.let.statement, {
                  name: owner.text,
                  assigns: owner.let.assigns,
                });
              }
              return owner.text;
            }
            if (!isTest(sf.fileName)) return null;
            if (opts.byId) {
              helpers.add('viewerOfId');
              return `viewerOfId(${id.getText(sf)})`;
            }
            const receiver = access.expression;
            if (!isPlainReceiver(receiver)) return null;
            helpers.add('viewerOf');
            return `viewerOf(${receiver.getText(sf)}, ${id.getText(sf)})`;
          };
          const made = rule({
            checker,
            sf,
            rel,
            call: node,
            method: decls.get(decl)!,
            receiver: access.expression,
            lineBefore,
            viewerFor,
          });
          if (made) edits.push(...made);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const [pattern, name] of ownerBindings) {
      const last = pattern.elements[pattern.elements.length - 1]!;
      const binding = name === 'viewer' ? 'viewer' : `viewer: ${name}`;
      edits.push({ start: last.getEnd(), end: last.getEnd(), text: `, ${binding}` });
    }
    for (const [statement, { name, assigns }] of ownerLets) {
      const binding = name === 'viewer' ? 'viewer' : `viewer: ${name}`;
      for (const assign of assigns) {
        const last = assign.properties[assign.properties.length - 1]!;
        edits.push({ start: last.getEnd(), end: last.getEnd(), text: `, ${binding}` });
      }
      const typed = /\bimport\b[^;]*\bRoomHarness\b[^;]*;/.test(sf.text)
        ? "RoomHarness['viewer']"
        : "ReturnType<typeof createRoomHarness>['viewer']";
      // Declared beside `human`, in the same statement, so the file keeps its length.
      const list = statement.declarationList;
      const last = list.declarations[list.declarations.length - 1]!;
      edits.push({ start: last.getEnd(), end: last.getEnd(), text: `, ${name}: ${typed}` });
    }
    let after = read(sf.fileName);
    if (edits.length > 0) after = applyEdits(after, edits);
    for (const name of helpers) after = withViewerImport(sf.fileName, after, name);
    write(sf.fileName, after);
  }
}

/**
 * The harness's own owner viewer for an argument that is the harness's owner author id, so the
 * call keeps its length: `h.human` becomes `h.viewer`, and a `human` destructured from a harness
 * becomes `viewer`, destructured beside it. `null` for anything else.
 */
function harnessOwner(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  arg: ts.Expression,
  ownerName: string
): {
  text: string;
  pattern?: ts.ObjectBindingPattern;
  let?: { statement: ts.VariableStatement; assigns: ts.ObjectLiteralExpression[] };
} | null {
  const hasViewer = (type: ts.Type) => {
    const viewer = type.getProperty('viewer');
    if (!viewer) return false;
    const declared = checker.getTypeOfSymbol(viewer);
    return declared.getProperty('seesEveryRoom') !== undefined;
  };
  if (ts.isPropertyAccessExpression(arg) && arg.name.text === 'human') {
    if (!isPlainReceiver(arg.expression)) return null;
    return hasViewer(checker.getTypeAtLocation(arg.expression))
      ? { text: `${arg.expression.getText()}.viewer` }
      : null;
  }
  if (!ts.isIdentifier(arg)) return null;
  const symbol = checker.getSymbolAtLocation(arg);
  const declaration = symbol?.valueDeclaration;
  if (declaration && ts.isVariableDeclaration(declaration)) {
    return letOwner(checker, sf, symbol!, declaration, ownerName, hasViewer);
  }
  if (!declaration || !ts.isBindingElement(declaration)) return null;
  const key = declaration.propertyName ?? declaration.name;
  if (!ts.isIdentifier(key) || key.text !== 'human' || declaration.dotDotDotToken) return null;
  const pattern = declaration.parent;
  if (!ts.isObjectBindingPattern(pattern)) return null;
  const holder = pattern.parent;
  if (!ts.isVariableDeclaration(holder) || !holder.initializer) return null;
  if (!hasViewer(checker.getTypeAtLocation(holder.initializer))) return null;
  // Bound already (an earlier run): use the name it was bound under.
  for (const element of pattern.elements) {
    const property = element.propertyName ?? element.name;
    if (ts.isIdentifier(property) && property.text === 'viewer' && ts.isIdentifier(element.name)) {
      return { text: element.name.text };
    }
  }
  return { text: ownerName, pattern };
}

/**
 * `let human: string;`, every assignment of which destructures it from a harness
 * (`({ …, human } = createRoomHarness(…))`): the owner viewer is destructured beside it each time,
 * into a `viewer` declared in the same `let`. `null` when any assignment is another shape.
 */
function letOwner(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  symbol: ts.Symbol,
  declaration: ts.VariableDeclaration,
  ownerName: string,
  hasViewer: (type: ts.Type) => boolean
): {
  text: string;
  let?: { statement: ts.VariableStatement; assigns: ts.ObjectLiteralExpression[] };
} | null {
  if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'human') return null;
  if (declaration.initializer) return null;
  const list = declaration.parent;
  const statement = list.parent;
  if (!ts.isVariableDeclarationList(list) || !ts.isVariableStatement(statement)) return null;
  const assigns: ts.ObjectLiteralExpression[] = [];
  let other = false;
  let bound: string | null = null;
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node !== declaration.name &&
      checker.getSymbolAtLocation(node) === symbol
    ) {
      const parent = node.parent;
      if (
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      )
        other = true;
    }
    if (
      ts.isShorthandPropertyAssignment(node) &&
      checker.getShorthandAssignmentValueSymbol(node) === symbol
    ) {
      const literal = node.parent;
      let up: ts.Node = literal.parent;
      while (ts.isParenthesizedExpression(up)) up = up.parent;
      if (
        ts.isObjectLiteralExpression(literal) &&
        ts.isBinaryExpression(up) &&
        up.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        hasViewer(checker.getTypeAtLocation(up.right))
      ) {
        const already = literal.properties.find(
          (p) => p.name && ts.isIdentifier(p.name) && p.name.text === 'viewer'
        );
        if (already) {
          bound = ts.isShorthandPropertyAssignment(already)
            ? 'viewer'
            : ts.isPropertyAssignment(already) && ts.isIdentifier(already.initializer)
              ? already.initializer.text
              : null;
        } else {
          assigns.push(literal);
        }
      } else {
        other = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (other) return null;
  if (bound !== null) return { text: bound }; // an earlier run bound it
  if (assigns.length === 0) return null;
  return { text: ownerName, let: { statement, assigns } };
}

// --- Prettier and the report ----------------------------------------------------------------

/** Run Prettier over every file the run touched. */
export async function format(): Promise<void> {
  for (const path of touched) {
    const options = (await prettier.resolveConfig(path)) ?? {};
    const text = read(path);
    const out = await prettier.format(text, { ...options, filepath: path });
    if (out !== text) writeFileSync(path, out);
  }
}

/** Print what the run touched and left, and exit 1 on a missed anchor. */
export function report(): void {
  console.log(`Touched ${touched.size} files.`);
  for (const path of [...touched].sort()) console.log(`  ${relative(ROOT, path)}`);
  if (leftovers.length) {
    console.log(`\nLEFT FOR A HAND EDIT (${leftovers.length}):`);
    for (const line of leftovers) console.log(`  ${line}`);
  }
  if (problems.length) {
    console.error(`\nANCHORS THAT DID NOT APPLY (${problems.length}):`);
    for (const line of problems) console.error(`  ${line}`);
    process.exit(1);
  }
}
