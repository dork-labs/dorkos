/**
 * G8a PR 3 (member checks, DOR-5150): the rooms READ methods take a `RoomViewer` at the
 * `RoomService` facade in place of an author id, every caller passes one, and their tests
 * follow (spec `specs/member-checks/02-specification.md` §8.4). The managers behind the facade
 * are unchanged: the facade hands them `viewer.authorId`, so no answer changes.
 *
 * HOW TO RE-RUN (a rebase is a re-run, not a hand merge). From the repository root, on a clean
 * checkout of the branch's base plus this script's commit:
 *
 *   1. Put the command below in a file and run it through the load gate (it loads the whole
 *      server program with the type checker, about 6 GB):
 *        NODE_OPTIONS=--max-old-space-size=8192 node scripts/codemods/g8a-room-viewer-reads.ts
 *      as `pnpm heavy bash <file>`.
 *   2. Re-apply the hand-edit commits that follow the script's output (`git cherry-pick`).
 *   3. Type-check the server. A call the script could not convert is printed under
 *      "LEFT FOR A HAND EDIT", and fails to compile until it passes a viewer.
 *   `--no-types` runs steps A, B and D only, outside the gate, to try the snippets.
 *
 * It is idempotent: a second run changes nothing. Each edit is anchored on code, not on a line
 * number, and an anchor that is gone is reported (exit 1) rather than guessed at.
 *
 * What it does, in order:
 *   A. The facade: each read method's author id parameter becomes `viewer: RoomViewer`, and its
 *      body hands `viewer.authorId` to the manager.
 *   B. The text edits in `g8a-room-viewer-reads.snippets` (the plumbing that makes viewers, the
 *      lint allow-list, and the callers whose viewer comes from somewhere no rule can see).
 *   C. With the type checker: every remaining call to a converted method whose viewer argument
 *      is still a string is rewritten. Production: by `ARG_RULES`. A test: the harness's owner
 *      author (`h.human`, or a `human` destructured from a harness) becomes the harness's owner
 *      viewer (`h.viewer`, or a `viewer` destructured beside it), so the call keeps its length;
 *      any other id becomes `viewerOf(<the service>, <the id>)` from
 *      `services/rooms/__tests__/room-viewers.ts`.
 *   D. Prettier over every file it touched.
 *
 * @module scripts/codemods/g8a-room-viewer-reads
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';
import { ARG_RULES, readSnippets, type Snippet } from './g8a-room-viewer-reads.edits.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER = join(ROOT, 'apps/server');
const SERVICE = join(SERVER, 'src/services/rooms/room-service.ts');
const VIEWERS_HELPER = join(SERVER, 'src/services/rooms/__tests__/room-viewers.ts');
const SNIPPETS = readSnippets(
  join(dirname(fileURLToPath(import.meta.url)), 'g8a-room-viewer-reads.snippets')
);

/** Each read method, and the index of its author id parameter. */
export const READ_METHODS: Readonly<Record<string, number>> = {
  listRooms: 0,
  listThreads: 0,
  getRoom: 1,
  listRoomSessions: 1,
  listEntries: 1,
  listEntryPage: 1,
  snapshot: 1,
  readHistory: 1,
  readEntry: 1,
  searchHistory: 1,
  searchScope: 0,
  listMemberRooms: 0,
  describeRoom: 1,
  findMemberRooms: 0,
  searchMemberRooms: 0,
  requireMembership: 1,
  exportRoom: 1,
  setReadCursor: 1,
  reseatOptions: 2,
  canReadAttachment: 1,
  assertCanReadFiles: 1,
};

const touched = new Set<string>();
const problems: string[] = [];
const leftovers: string[] = [];

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function write(path: string, text: string): void {
  if (read(path) === text) return;
  writeFileSync(path, text);
  touched.add(path);
}

/** Apply text edits (start, end, replacement), last first. */
function applyEdits(text: string, edits: { start: number; end: number; text: string }[]): string {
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

// --- A. The facade ------------------------------------------------------------------------

function convertFacade(): void {
  const text = read(SERVICE);
  const sf = ts.createSourceFile(SERVICE, text, ts.ScriptTarget.Latest, true);
  const edits: { start: number; end: number; text: string }[] = [];
  const seen = new Set<string>();
  sf.forEachChild((node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== 'RoomService') return;
    for (const member of node.members) {
      if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
      const name = member.name.text;
      const at = READ_METHODS[name];
      if (at === undefined) continue;
      seen.add(name);
      const param = member.parameters[at];
      if (!param || !ts.isIdentifier(param.name)) {
        // `reseatOptions(...args)`: rewritten by a snippet.
        continue;
      }
      const old = param.name.text;
      if (old === 'viewer') continue; // converted already
      edits.push({ start: param.getStart(sf), end: param.getEnd(), text: 'viewer: RoomViewer' });
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && n.text === old && n !== param.name) {
          edits.push({ start: n.getStart(sf), end: n.getEnd(), text: 'viewer.authorId' });
        }
        ts.forEachChild(n, visit);
      };
      if (member.body) visit(member.body);
    }
  });
  for (const name of Object.keys(READ_METHODS)) {
    if (!seen.has(name)) problems.push(`room-service.ts: no RoomService.${name} to convert`);
  }
  write(SERVICE, applyEdits(text, edits));
}

// --- B. Text edits ------------------------------------------------------------------------

/** Text without whitespace or trailing commas, to know an edit Prettier has reflowed since. */
function squash(text: string): string {
  return text.replace(/\s+/g, '').replace(/,(?=[}\])]|$)/g, '');
}

function applySnippet(snippet: Snippet): void {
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
  // Applied already, perhaps reflowed by Prettier since: compare without whitespace. An edit
  // that only removes text is applied once its text is gone.
  if (snippet.to === '' ? count === 0 : squash(text).includes(squash(snippet.to))) return;
  if (snippet.mode === 'all' ? count === 0 : count !== 1) {
    problems.push(
      `${snippet.file}: anchor found ${count} times: ${JSON.stringify(snippet.from.slice(0, 90))}`
    );
    return;
  }
  write(path, text.split(snippet.from).join(snippet.to));
}

// --- C. Callers, with the type checker ------------------------------------------------------

function isTest(path: string): boolean {
  return /\/__tests__\/|\.test\.ts$/.test(path);
}

function importSpecifier(fromFile: string, target: string): string {
  let spec = relative(dirname(fromFile), target).replace(/\.ts$/, '.js');
  if (!spec.startsWith('.')) spec = `./${spec}`;
  return spec;
}

/**
 * Import `viewerOf`, once: into the file's value import from the room test harness, which
 * re-exports it, or else as its own import of the helper after the last import.
 */
function withViewerImport(path: string, text: string): string {
  if (/\bimport\s*\{[^}]*\bviewerOf\b[^}]*\}\s*from/.test(text)) return text;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const harness = imports.find((node) => {
    const spec = (node.moduleSpecifier as ts.StringLiteral).text;
    const bindings = node.importClause?.namedBindings;
    return (
      spec.endsWith('/room-test-harness.js') &&
      !node.importClause?.isTypeOnly &&
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0
    );
  });
  if (harness) {
    const bindings = harness.importClause!.namedBindings as ts.NamedImports;
    const last = bindings.elements[bindings.elements.length - 1]!;
    return `${text.slice(0, last.getEnd())}, viewerOf${text.slice(last.getEnd())}`;
  }
  const after = imports.length ? imports[imports.length - 1]!.getEnd() : 0;
  const line = `import { viewerOf } from '${importSpecifier(path, VIEWERS_HELPER)}';`;
  return after === 0 ? `${line}\n${text}` : `${text.slice(0, after)}\n${line}${text.slice(after)}`;
}

function convertCallers(): void {
  const config = ts.readConfigFile(join(SERVER, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, SERVER);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const checker = program.getTypeChecker();
  const service = program.getSourceFile(SERVICE);
  if (!service) throw new Error('room-service.ts is not in the server program');
  const decls = new Set<ts.Node>();
  service.forEachChild((node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== 'RoomService') return;
    for (const member of node.members) {
      if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
        if (member.name.text in READ_METHODS) decls.add(member);
      }
    }
  });
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(`${SERVER}/src/`)) continue;
    const rel = relative(ROOT, sf.fileName);
    const edits: { start: number; end: number; text: string }[] = [];
    const lines = sf.text.split('\n');
    /** The owner bindings this file gains: `{ …, human }` patterns that get `viewer` too. */
    const ownerBindings = new Map<ts.ObjectBindingPattern, string>();
    /** `let human: string;` declarations that gain a `let viewer` beside them, and their assignments. */
    const ownerLets = new Map<
      ts.VariableStatement,
      { name: string; assigns: ts.ObjectLiteralExpression[] }
    >();
    const ownerName = /\bviewer\b/.test(sf.text) ? 'ownerViewer' : 'viewer';
    let needsHelper = false;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const access = node.expression;
        const method = access.name.text;
        const at = READ_METHODS[method];
        const symbol = at === undefined ? undefined : checker.getSymbolAtLocation(access.name);
        if (at !== undefined && symbol?.declarations?.some((d) => decls.has(d))) {
          const arg = node.arguments[at];
          const line = arg ? sf.getLineAndCharacterOfPosition(arg.getStart(sf)).line + 1 : 0;
          // A row that shows a string is refused (`@ts-expect-error` on the line before) stays.
          const expected = /@ts-expect-error/.test(lines[line - 2] ?? '');
          const type = arg ? checker.getTypeAtLocation(arg) : undefined;
          // An id a test read back untyped (a response body's field) is an author id too.
          const untyped = type !== undefined && (type.flags & ts.TypeFlags.Any) !== 0;
          if (arg && type && !expected && (isStringy(type) || (untyped && isTest(sf.fileName)))) {
            const argText = arg.getText(sf);
            const receiver = access.expression.getText(sf);
            const ruled = ruleFor(rel, method, argText);
            const owner = isTest(sf.fileName) ? harnessOwner(checker, sf, arg, ownerName) : null;
            if (ruled !== null) {
              edits.push({ start: arg.getStart(sf), end: arg.getEnd(), text: ruled });
            } else if (owner !== null) {
              edits.push({ start: arg.getStart(sf), end: arg.getEnd(), text: owner.text });
              if (owner.pattern) ownerBindings.set(owner.pattern, owner.text);
              if (owner.let)
                ownerLets.set(owner.let.statement, {
                  name: owner.text,
                  assigns: owner.let.assigns,
                });
            } else if (isTest(sf.fileName) && isPlainReceiver(access.expression)) {
              edits.push({
                start: arg.getStart(sf),
                end: arg.getEnd(),
                text: `viewerOf(${receiver}, ${argText})`,
              });
              needsHelper = true;
            } else {
              leftovers.push(`${rel}:${line} ${method}(… ${argText} …)`);
            }
          }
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
    if (needsHelper) after = withViewerImport(sf.fileName, after);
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
  if (list.declarations.length !== 1) return null;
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

/** A string, or a union of strings: an author id. */
function isStringy(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((t) => isStringy(t));
  return (type.flags & ts.TypeFlags.StringLike) !== 0;
}

/** A receiver the helper may read twice without a second effect: names, property reads, `getRoomService()`. */
function isPlainReceiver(node: ts.Expression): boolean {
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

function ruleFor(rel: string, method: string, arg: string): string | null {
  for (const rule of ARG_RULES) {
    if (!rule.file.test(rel)) continue;
    if (rule.method && rule.method !== method) continue;
    const match = typeof rule.arg === 'string' ? arg === rule.arg : rule.arg.exec(arg);
    if (!match) continue;
    return typeof rule.to === 'function' ? rule.to(arg) : rule.to;
  }
  return null;
}

// --- D. Prettier ----------------------------------------------------------------------------

async function format(): Promise<void> {
  for (const path of touched) {
    const options = (await prettier.resolveConfig(path)) ?? {};
    const text = read(path);
    const out = await prettier.format(text, { ...options, filepath: path });
    if (out !== text) writeFileSync(path, out);
  }
}

// --- Run ------------------------------------------------------------------------------------

convertFacade();
for (const snippet of SNIPPETS) applySnippet(snippet);
if (process.argv.includes('--no-types')) {
  console.log('Skipped the typed pass (--no-types).');
} else {
  convertCallers();
}
await format();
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
