/**
 * The computer entry's value-import graph, as esbuild bundles it (spec
 * `computer-side-starts-alone` §7.4, Security condition C11), for
 * `computer-entry-imports.test.ts`.
 *
 * esbuild drops type-only imports, so what it reaches is what the bundle
 * loads. Packages are left external; repository files are followed. A walk
 * cannot follow code loaded by a name it cannot read, so every walked file is
 * scanned (comments and literals blanked by `scripts/lib/code-only.mjs`) for
 * a computed `require` or `import()`, a `createRequire` whose require is
 * called (one used only to `.resolve` a path loads nothing), a native `.node`
 * addon, and a child entry (`fork`, `new Worker`, or a spawn of
 * `process.execPath`). A child entry named by a literal path is walked as a
 * root of its own; any other is a computed load, and fails.
 *
 * @module __tests__/computer-entry-graph
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { codeOnly, lexWithoutComments } from '../../../../scripts/lib/code-only.mjs';

/** The repository root. */
export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** What one walk found. */
export interface EntryGraph {
  /** Every repository file the roots reach, repo-relative and sorted, child entries included. */
  files: string[];
  /** Every load the walk could not follow, as "<file>: <what>". */
  computedLoads: string[];
  /** The child entries walked as roots of their own, repo-relative. */
  childRoots: string[];
}

/** One computed-load pattern, matched on a file's code with literals blanked. */
interface LoadPattern {
  /** What the finding says. */
  what: string;
  /** Matched against `codeOnly` text. */
  pattern: RegExp;
  /** Whether a literal first argument names a child entry to walk instead of failing. */
  childEntry?: boolean;
}

// In `codeOnly` text a literal argument is blanks, so `(\s*[),]` means "a literal".
const LOADS: readonly LoadPattern[] = [
  { what: 'a computed require', pattern: /\brequire\s*\(\s*(?![\s),])/gu },
  { what: 'a computed import()', pattern: /\bimport\s*\(\s*(?![\s),])/gu },
  { what: 'a forked child entry', pattern: /\bfork\s*\(/gu, childEntry: true },
  { what: 'a worker entry', pattern: /\bnew\s+Worker\s*\(/gu, childEntry: true },
  {
    what: 'a spawn of this Node',
    pattern: /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*process\.execPath\b/gu,
  },
];

/**
 * The `createRequire`s whose require is called, so loads code: one bound to a
 * name the file then calls, or one called where it is made. A require used
 * only for `.resolve` (finding an executable's path) loads nothing.
 */
function requiresThatLoad(code: string): number {
  let loads = 0;
  for (const made of code.matchAll(/(?:\b(\w+)\s*=\s*)?\bcreateRequire\s*\(/gu)) {
    const name = made[1];
    if (!name) {
      loads += 1;
      continue;
    }
    if (new RegExp(`(?<![.\\w])${name}\\s*\\(`, 'u').test(code)) loads += 1;
  }
  return loads;
}

/** The literal path a child entry's first argument names, or `undefined` when it is computed. */
function literalChild(file: string, literalText: string, argsAt: number): string | undefined {
  const args = literalText.slice(argsAt);
  const direct = /^\s*(['"])([^'"]+)\1\s*[,)]/u.exec(args);
  const viaUrl = /^\s*new\s+URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)\s*[,)]/u.exec(
    args
  );
  const named = direct?.[2] ?? viaUrl?.[2];
  if (!named) return undefined;
  const candidates = [named, named.replace(/\.[cm]?js$/u, '.ts')].map((n) =>
    isAbsolute(n) ? n : resolve(dirname(file), n)
  );
  return candidates.find((c) => existsSync(c));
}

/**
 * Scan one file for loads a walk cannot follow.
 *
 * @param file - Absolute path.
 * @returns The computed loads, and the literal child entries to walk.
 */
export function scanLoads(file: string): { computed: string[]; children: string[] } {
  const text = readFileSync(file, 'utf8');
  const code = codeOnly(text, file);
  const literals = lexWithoutComments(text, file).code;
  const computed: string[] = [];
  const children: string[] = [];
  for (const { what, pattern, childEntry } of LOADS) {
    for (const match of code.matchAll(pattern)) {
      const child = childEntry
        ? literalChild(file, literals, (match.index ?? 0) + match[0].length)
        : undefined;
      if (child) children.push(child);
      else computed.push(`${relative(REPO_ROOT, file)}: ${what}`);
    }
  }
  for (let i = requiresThatLoad(code); i > 0; i -= 1)
    computed.push(`${relative(REPO_ROOT, file)}: a createRequire whose require is called`);
  return { computed, children };
}

/** Walk one root's graph with esbuild; package imports stay external, `.node` files are recorded. */
async function walkOne(root: string): Promise<{ files: string[]; addons: string[] }> {
  const addons: string[] = [];
  const plugin: Plugin = {
    name: 'computer-entry-graph',
    setup(builder) {
      builder.onResolve({ filter: /\.node$/ }, (args) => {
        addons.push(`${relative(REPO_ROOT, args.importer)}: a native addon (${args.path})`);
        return { external: true };
      });
      // esbuild reads the filter as a Go regular expression, which takes no `u` flag.
      builder.onResolve({ filter: /^[^./]/ }, () => ({ external: true }));
    },
  };
  const result = await build({
    entryPoints: [root],
    absWorkingDir: REPO_ROOT,
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    plugins: [plugin],
  });
  const files = Object.keys(result.metafile.inputs).filter(
    (input) => !input.includes('node_modules/') && !input.startsWith('<')
  );
  return { files, addons };
}

/**
 * Walk the roots' value-import graphs, each child entry as a root of its own.
 *
 * @param roots - Entry files, absolute or repo-relative.
 */
export async function walkEntryGraph(roots: readonly string[]): Promise<EntryGraph> {
  const files = new Set<string>();
  const computedLoads: string[] = [];
  const childRoots: string[] = [];
  const queue = roots.map((r) => (isAbsolute(r) ? r : join(REPO_ROOT, r)));
  const walked = new Set<string>();
  while (queue.length > 0) {
    const root = queue.shift() as string;
    if (walked.has(root)) continue;
    walked.add(root);
    const { files: reached, addons } = await walkOne(root);
    computedLoads.push(...addons);
    for (const file of reached) {
      if (files.has(file)) continue;
      files.add(file);
      const { computed, children } = scanLoads(join(REPO_ROOT, file));
      computedLoads.push(...computed);
      for (const child of children) {
        childRoots.push(relative(REPO_ROOT, child));
        queue.push(child);
      }
    }
  }
  return {
    files: [...files].sort(),
    computedLoads: [...new Set(computedLoads)].sort(),
    childRoots,
  };
}
