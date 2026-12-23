/**
 * The server's composition root as one text, for the source guards that pin
 * its wiring and its boot order.
 *
 * `start()` in `index.ts` runs startup as a sequence of steps in `startup/steps/`
 * (`claimDataDirectory`, `wireRooms`, …), each called as `step(refs, …)`, and
 * of compose functions in `startup/compose/` (`computer.startSessionServices`,
 * `space.foldAgentIds`, …), which the harness composes too and which call
 * steps of their own. A guard that asks "is X wired before Y" cares about the
 * order the code runs in, not which file holds it, so this returns `index.ts`
 * with every step call replaced by that step's own body, and every compose
 * call that reaches a step replaced by the compose function's body, with the
 * steps it calls inlined in turn, all in the order `start()` calls them. A
 * compose call that reaches no step (`serverRolePolicy()`, `openSettings(…)`)
 * is left as written. The inlined files' imports are added after `index.ts`'s
 * own, written relative to `apps/server/src` as `index.ts` would write them.
 * The result parses as TypeScript; it is a text to search, never a module to
 * run.
 *
 * What it does not do: undo `refs.`. The steps reach the server's live
 * references (`startup/server-refs.ts`) through `refs`, and a guard that names
 * one of them names it the way the code now reads.
 *
 * @module __tests__/composition-root
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** `apps/server/src`. */
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STEPS = path.join(SRC, 'startup', 'steps') + path.sep;
const COMPOSE = path.join(SRC, 'startup', 'compose') + path.sep;

/** The composition root's own path, for messages and parsers that want one. */
export const COMPOSITION_ROOT_PATH = path.join(SRC, 'index.ts');

/** A function one file imports: the file it lives in and its exported name. */
interface Imported {
  file: string;
  name: string;
}

/** What one file imports from `startup/steps/` and `startup/compose/`. */
interface FileImports {
  /** Local name to step. */
  steps: Map<string, Imported>;
  /** Local name to a compose function imported by name. */
  composeNamed: Map<string, Imported>;
  /** Namespace (`import * as computer`) to compose file. */
  composeNamespaces: Map<string, string>;
}

/** What one composition collects as it inlines. */
interface Composition {
  /** Each step (`file#name`) by how many times it was inlined. */
  inlined: Map<string, number>;
  /** Every step the reached files import, which must each be inlined once. */
  expected: Set<string>;
  /** The inlined files' imports, rewritten relative to `apps/server/src`. */
  imports: string[];
}

/** A parsed file under `apps/server/src`. */
function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

/**
 * A relative import, written relative to `apps/server/src` as `index.ts`
 * would write it. A package import is returned as it is.
 *
 * @param specifier - The specifier as the file wrote it.
 * @param file - The importing file's own path.
 */
function fromSrc(specifier: string, file: string): string {
  if (!specifier.startsWith('.')) return specifier;
  return `./${path
    .relative(SRC, path.resolve(path.dirname(file), specifier))
    .split(path.sep)
    .join('/')}`;
}

/**
 * The steps and compose functions one file imports. Every value imported from
 * `startup/steps/` is a step.
 *
 * @param file - The parsed importing file.
 */
function readImports(file: ts.SourceFile): FileImports {
  const found: FileImports = {
    steps: new Map(),
    composeNamed: new Map(),
    composeNamespaces: new Map(),
  };
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (!specifier.startsWith('.') || !clause || clause.isTypeOnly) continue;
    const target = path.resolve(path.dirname(file.fileName), specifier.replace(/\.js$/, '.ts'));
    const bindings = clause.namedBindings;
    if (target.startsWith(STEPS)) {
      if (!bindings || !ts.isNamedImports(bindings) || clause.name)
        throw new Error(
          `${file.fileName} imports ${specifier} in a shape this reader does not inline`
        );
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue;
        const name = (element.propertyName ?? element.name).text;
        found.steps.set(element.name.text, { file: target, name });
      }
    } else if (target.startsWith(COMPOSE)) {
      if (bindings && ts.isNamespaceImport(bindings)) {
        found.composeNamespaces.set(bindings.name.text, target);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const name = (element.propertyName ?? element.name).text;
          found.composeNamed.set(element.name.text, { file: target, name });
        }
      }
    }
  }
  return found;
}

/** `file#name`, one step's key. */
function key(imported: Imported): string {
  return `${imported.file}#${imported.name}`;
}

/**
 * The body of one exported function declaration, parsed.
 *
 * @param imported - The function and the file it lives in.
 */
function functionBody(imported: Imported): { file: ts.SourceFile; body: ts.Block } {
  const file = parse(imported.file);
  const declaration = file.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === imported.name
  );
  if (!declaration?.body) throw new Error(`${imported.name} has no body to read`);
  return { file, body: declaration.body };
}

/** A file's imports, rewritten relative to `apps/server/src`. */
function rewrittenImports(file: ts.SourceFile): string[] {
  return file.statements
    .filter(
      (node): node is ts.ImportDeclaration & { moduleSpecifier: ts.StringLiteral } =>
        ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
    )
    .map((node) => {
      const specifier = node.moduleSpecifier.text;
      return node.getText(file).replace(`'${specifier}'`, `'${fromSrc(specifier, file.fileName)}'`);
    });
}

/**
 * A block's inner text with each statement that calls a step or a compose
 * function reaching one replaced by the callees' bodies, in call order.
 *
 * @param file - The file holding the block.
 * @param block - `start()`'s body, or a compose function's.
 * @param composition - What this composition collects.
 * @param inCompose - Whether the block is a compose function's, where a step
 *   may be called with any arguments (`wireComputerOwner()`), not only `refs`.
 * @param stack - The compose functions being inlined, to refuse a cycle.
 * @returns The text, and whether any step was inlined in it.
 */
function inlineBlock(
  file: ts.SourceFile,
  block: ts.Block,
  composition: Composition,
  inCompose: boolean,
  stack: string[]
): { text: string; reached: boolean } {
  const imports = readImports(file);
  const edits: { from: number; to: number; text: string }[] = [];
  let reached = false;
  for (const statement of block.statements) {
    const bodies: string[] = [];
    let steps = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const step = calledStep(node, imports, inCompose);
        const compose = step ? undefined : calledCompose(node, imports);
        if (step) {
          steps += 1;
          composition.inlined.set(key(step), (composition.inlined.get(key(step)) ?? 0) + 1);
          const { file: stepFile, body } = functionBody(step);
          bodies.push(stepFile.getFullText().slice(body.getStart() + 1, body.end - 1));
          composition.imports.push(...rewrittenImports(stepFile));
        } else if (compose) {
          const inlined = inlineCompose(compose, composition, stack);
          if (inlined) bodies.push(inlined);
        }
      }
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    visit(statement);
    if (steps > 1)
      throw new Error(`one statement in ${file.fileName} calls ${steps} startup steps`);
    if (bodies.length === 0) continue;
    reached = true;
    edits.push({ from: statement.getStart(), to: statement.getEnd(), text: bodies.join('\n') });
  }
  const start = block.getStart() + 1;
  let text = file.getFullText().slice(start, block.end - 1);
  for (const edit of edits.sort((a, b) => b.from - a.from)) {
    text = text.slice(0, edit.from - start) + edit.text + text.slice(edit.to - start);
  }
  return { text, reached };
}

/**
 * One compose function's body with its steps inlined, or `undefined` when it
 * reaches no step and stays a call. Reaching one makes its file's steps part
 * of the exactly-once check, and its imports part of the text.
 *
 * @param compose - The compose function and its file.
 * @param composition - What this composition collects.
 * @param stack - The compose functions being inlined.
 */
function inlineCompose(
  compose: Imported,
  composition: Composition,
  stack: string[]
): string | undefined {
  if (stack.includes(key(compose)))
    throw new Error(
      `compose functions call each other in a cycle: ${[...stack, key(compose)].join(' → ')}`
    );
  const { file, body } = functionBody(compose);
  const { text, reached } = inlineBlock(file, body, composition, true, [...stack, key(compose)]);
  if (!reached) return undefined;
  for (const step of readImports(file).steps.values()) composition.expected.add(key(step));
  composition.imports.push(...rewrittenImports(file));
  return text;
}

/**
 * `index.ts` with each `startup/steps/` step it calls from `start()` replaced by
 * the step's body, and each `startup/compose/` function that reaches a step
 * replaced by its own, in boot order. Read fresh on every call.
 *
 * @returns The composed source text.
 */
export function compositionRootSource(): string {
  const index = parse(COMPOSITION_ROOT_PATH);
  const text = index.getFullText();
  const start = index.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === 'start'
  );
  if (!start?.body) throw new Error('index.ts has no start() to read');

  const composition: Composition = {
    inlined: new Map(),
    expected: new Set([...readImports(index).steps.values()].map(key)),
    imports: [],
  };
  const body = inlineBlock(index, start.body, composition, false, []);

  // A step called any other way (not as a statement of `start()` or of a
  // compose function it reaches, in `start()` not with `refs` first, or twice)
  // would drop out of the composed text, or appear in it twice, and every guard
  // reading it would quietly read the wrong boot.
  for (const step of composition.expected) {
    const count = composition.inlined.get(step) ?? 0;
    if (count !== 1)
      throw new Error(
        `startup step ${path.relative(SRC, step)} is inlined ${count} times; start() must call it once, as step(refs, …) or through a compose function`
      );
  }

  const composed =
    text.slice(0, start.body.getStart() + 1) + body.text + text.slice(start.body.end - 1);
  const lastImport = [...index.statements].filter(ts.isImportDeclaration).at(-1);
  const at = lastImport ? lastImport.getEnd() : 0;
  return `${composed.slice(0, at)}\n${composition.imports.join('\n')}${composed.slice(at)}`;
}

/**
 * The step a call calls: in `start()` only as `step(refs, …)`, in a compose
 * function with any arguments.
 *
 * @param call - A call inside a block being inlined.
 * @param imports - The block's file's imports.
 * @param anyArguments - Whether a step may be called without `refs` first.
 */
function calledStep(
  call: ts.CallExpression,
  imports: FileImports,
  anyArguments: boolean
): Imported | undefined {
  if (!ts.isIdentifier(call.expression)) return undefined;
  const step = imports.steps.get(call.expression.text);
  if (!step) return undefined;
  const first = call.arguments[0];
  if (anyArguments || (first !== undefined && ts.isIdentifier(first) && first.text === 'refs'))
    return step;
  return undefined;
}

/**
 * The compose function a call calls, as `space.foldAgentIds(…)` or as a
 * function imported by name.
 *
 * @param call - A call inside a block being inlined.
 * @param imports - The block's file's imports.
 */
function calledCompose(call: ts.CallExpression, imports: FileImports): Imported | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return imports.composeNamed.get(callee.text);
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    const file = imports.composeNamespaces.get(callee.expression.text);
    return file ? { file, name: callee.name.text } : undefined;
  }
  return undefined;
}
