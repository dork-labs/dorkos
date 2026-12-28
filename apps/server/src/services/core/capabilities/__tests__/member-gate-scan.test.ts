/**
 * Who calls the member gate, and how often (spec `member-checks` §7.1, §7.5; the
 * architect's rows for G5). The gate-bypass scan's member-gate row lives here,
 * beside it: `gate-bypass-scan.test.ts` is at its line limit.
 *
 * Every production call of the gate's entry points is listed with the function it
 * sits in, and the list must equal {@link EXPECTED} exactly. That names every caller
 * (a new path around the gate turns it red, as a dropped one does), and shows that a
 * call on each path meets the gate exactly once, never twice and never zero:
 * `registry.invoke`, `runGate` (the hand tools), `authorizeCapability` (through the
 * registry's `memberGateFor`) and the hand-route helper.
 *
 * What it does not catch: it parses each file on its own, so a call through an alias
 * slips past. It exists for an honest new path, not one hiding.
 *
 * @module services/core/capabilities/__tests__/member-gate-scan
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The gate's entry points, and the registry's one shared call of it. */
const CALLEES = new Set(['memberGate', 'gateMember', 'memberGateFor', 'memberGateForRoute']);

/**
 * Every production call, as `file › function › callee × count`. A hand route that
 * calls `memberGateForRoute` joins here, beside its census entry
 * (`http/__tests__/member-gate-routes.test.ts`).
 */
const EXPECTED = [
  // The hand-route helper asks the gate once.
  'http/member-gate.ts › memberGateForRoute › memberGate × 1',
  // G7's hand routes, once per route: the two Direct chats routes and the search.
  'routes/direct-chats.ts › createDirectChatRoutes › memberGateForRoute × 2',
  'routes/search.ts › createSearchRoutes › memberGateForRoute × 1',
  // A person's call that stands for an older action (DOR-4978) meets that action's gate too, as
  // its hand route did. An agent's meets it through `authorizeCapability`.
  'services/core/capabilities/caller-split/declaration.ts › decideCallerSplit › memberGateFor × 1',
  // The registry's one call of the gate, which both of its paths share.
  'services/core/capabilities/registry.ts › gateMember › memberGate × 1',
  'services/core/capabilities/registry.ts › invoke › gateMember × 1',
  'services/core/capabilities/registry.ts › memberGateFor › gateMember × 1',
  // A route that performs a capability itself, through the registry's gate.
  'services/core/capabilities/tier-enforcement.ts › authorizeCapability › memberGateFor × 1',
  // One call that performs the same capability several times meets it for each.
  'services/core/capabilities/tier-enforcement.ts › authorizeCapabilityBatch › memberGateFor × 1',
  // Releasing a prepared chat rechecks membership for the original spin-off action.
  'startup/agent-tool-reach/session-start.ts › recheckRegisteredSpinOff › memberGateFor × 1',
];

/** Every `.ts` file under `apps/server/src`, excluding tests and declaration files. */
async function productionSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      files.push(...(await productionSources(full)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

/** The callee's name, plain (`memberGate(`) or as a member (`registry.memberGateFor(`). */
function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** The name of the function a node sits in: a declaration, a method, or a named arrow. */
function enclosingName(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) {
      return at.name.getText();
    }
    if (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) {
      const owner = at.parent;
      if (ts.isVariableDeclaration(owner) || ts.isPropertyAssignment(owner)) {
        return owner.name.getText();
      }
    }
  }
  return '(module)';
}

/** Every call of a gate entry point in one file, counted per enclosing function. */
function gateCalls(text: string, file: string): Map<string, number> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const counts = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name !== undefined && CALLEES.has(name)) {
        const key = `${enclosingName(node)} › ${name}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return counts;
}

describe('the member gate is met once on every path, and only on the listed ones', () => {
  it('every production call of the gate is listed, with its function and count', async () => {
    // Purpose: fails if a path reached the gate twice, skipped it, or a new path called it
    // (or went around it by calling a sibling) without being listed here.
    const files = await productionSources(SERVER_SRC);
    expect(files.length).toBeGreaterThan(100);
    const found: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf-8');
      if (![...CALLEES].some((name) => text.includes(`${name}(`))) continue;
      const relative = path.relative(SERVER_SRC, file);
      for (const [where, count] of gateCalls(text, relative)) {
        found.push(`${relative} › ${where} × ${count}`);
      }
    }
    expect(found.sort()).toEqual([...EXPECTED].sort());
  });
});
