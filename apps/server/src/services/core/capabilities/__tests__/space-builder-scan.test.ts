/**
 * Who may hand `composeRegistry` its space builder (spec `member-checks` §5.2,
 * M8: "none can choose it").
 *
 * A caller of `registry.invoke` cannot choose the space: invoke builds it on
 * every call and drops a supplied one (`registry.space-in-call.test.ts`). The
 * builder itself is a compose-time argument, though, so a production module
 * that composed a registry with its own builder could choose the space for
 * every call through that registry. This scan pins who passes it: no
 * production module today. Item 15 adds the one startup caller that names a
 * team space; add it to {@link ALLOWED} with why, in that step's review.
 *
 * What it does not catch: it parses each file on its own, so a call through an
 * alias of `composeRegistry` slips past. The defect it exists for is an honest
 * new composer passing a fourth argument, not one hiding it.
 *
 * @module services/core/capabilities/__tests__/space-builder-scan
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The argument position of the space builder (0-based): after domains, deps and the observer. */
const BUILDER_ARGUMENT = 3;

/** Production modules allowed to pass the builder, relative to `apps/server/src`, each with why. */
const ALLOWED: Record<string, string> = {};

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

/** Whether a call's callee is `composeRegistry`, plain or as a member. */
function callsCompose(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text === 'composeRegistry';
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'composeRegistry';
}

/** Every `composeRegistry` call in one file, and whether it passes the builder. */
function composeCalls(text: string, file: string): { passesBuilder: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const calls: { passesBuilder: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && callsCompose(node)) {
      const args = node.arguments;
      // A spread could carry the builder in any position, so it counts as passing it.
      const passesBuilder =
        args.length > BUILDER_ARGUMENT || args.some((arg) => ts.isSpreadElement(arg));
      calls.push({ passesBuilder });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

const SCANNED = await Promise.all(
  (await productionSources(SERVER_SRC)).map(async (file) => {
    const relative = path.relative(SERVER_SRC, file).split(path.sep).join('/');
    return { relative, calls: composeCalls(await readFile(file, 'utf-8'), file) };
  })
);

describe('the space builder is passed only where reviewed', () => {
  it('found the production composers to scan', () => {
    // Purpose: fails if the scan read nothing, so its empty answer would prove nothing.
    expect(SCANNED.filter((f) => f.calls.length > 0).length).toBeGreaterThanOrEqual(2);
  });

  it('no production module hands composeRegistry a space builder unless listed', () => {
    // Purpose: fails if a production composer could choose the space for every call
    // through its registry without a review naming it.
    const passing = SCANNED.filter((f) => f.calls.some((c) => c.passesBuilder))
      .map((f) => f.relative)
      .filter((relative) => !(relative in ALLOWED));
    expect(passing).toEqual([]);
  });
});
