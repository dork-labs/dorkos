/**
 * The vocab gate's code-names scope (DOR-5598): no name in code says "wifi".
 *
 * The network listener carries wired and VPN traffic too, so its code says
 * `network`, and its route, ingress and stored session route say `lan`. This
 * scope keeps it that way: in every source file under an app's or a package's
 * `src`, tests included, a token holding "wifi" in any case fails the gate. A
 * token is an identifier, a string or template literal (a wire value, a stored
 * key, a path, a test id), a regular expression or JSX text. A file name
 * holding it fails too. Comments and test titles are prose, which
 * `code-prose.ts` judges.
 *
 * The spelled-out "Wi-Fi" is prose, not a name, so this scope leaves it to the
 * copy and code-prose scopes.
 *
 * What may still say it is {@link KEPT_NAMES}: names stored before the rename
 * that are read for good, the radio's own icon, and the rows that pin the
 * value before. Each has its reason. Nothing else is allowlisted, and there is
 * no `allowlist.json` entry for this scope.
 *
 * @module scripts/vocab-gate/code-names
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import type { Violation } from '../check-vocab-gate.js';

/** The wave name a code-names hit reports under. */
export const CODE_NAMES_WAVE = 'code-names';

/** A name that may still hold the word, where, and why. */
interface KeptName {
  /** The text kept, in any case: removed from a token before it is judged. */
  readonly text: string;
  /** Only in files whose repo-relative path holds this; anywhere when absent. */
  readonly path?: string;
  /** Only as a whole identifier, never inside a longer token. */
  readonly wholeIdentifier?: boolean;
  /** Why it stays. */
  readonly reason: string;
}

/**
 * Every name allowed to keep the word. Short on purpose: add one only with a reason.
 *
 * @internal Exported for testing.
 */
export const KEPT_NAMES: readonly KeptName[] = [
  {
    text: 'wifi_agent_turns_at',
    reason: 'The stored session column; code reads it as `networkAgentTurnsAt`.',
  },
  {
    text: 'wifi-open',
    reason: 'A card reason stored before DOR-5598, read as `network-open` for good.',
  },
  {
    text: 'auth.wifi_sign_in_approved',
    reason: 'Audit rows written before DOR-5598 stay as written.',
  },
  { text: 'Wifi', wholeIdentifier: true, reason: 'The radio icon from lucide-react.' },
  { text: 'WifiOff', wholeIdentifier: true, reason: 'The radio icon from lucide-react.' },
  {
    text: 'wifi',
    path: 'apps/server/src/services/core/auth/sessions/__tests__/network-names.test.ts',
    reason: 'Pins that each name before DOR-5598 is gone or kept.',
  },
  {
    text: 'wifi',
    path: 'apps/server/src/services/core/auth/sessions/__tests__/session-route-lan.test.ts',
    reason: 'Pins that the route before `lan` works nowhere.',
  },
  {
    text: 'wifi',
    path: 'apps/server/src/services/core/auth/__tests__/session-route.integration.test.ts',
    reason: 'Pins that a device signed in before the update stays signed in.',
  },
  {
    text: 'wifi',
    path: 'packages/db/src/__tests__/session-route-lan-migration.test.ts',
    reason: 'Pins the migration that moves the stored route to `lan`.',
  },
  {
    text: '/api/wifi-sign-in/',
    path: 'apps/server/src/http/sign-in/__tests__/network-sign-in-paths.integration.test.ts',
    reason: 'Pins that the sign-in paths before DOR-5598 answer 404.',
  },
];

const WORD = /wifi/i;

/** Path segments never scanned: installs, builds, dev data and generated code. */
const EXCLUDED_SEGMENTS = ['/node_modules/', '/dist/', '/.temp/', '/build/', '/generated/'];

const SOURCE_FILE = /\.(c|m)?tsx?$|\.(c|m)?jsx?$/;

/** Whether `token` (an identifier when `identifier`) still says the word once kept names go. */
function saysWord(token: string, file: string, identifier: boolean): boolean {
  let rest = token;
  for (const kept of KEPT_NAMES) {
    if (kept.path !== undefined && !file.includes(kept.path)) continue;
    if (kept.wholeIdentifier) {
      if (identifier && rest === kept.text) return false;
      continue;
    }
    rest = rest.replace(new RegExp(kept.text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi'), ' ');
  }
  return WORD.test(rest);
}

/** The test functions whose first argument is a title: prose, which `code-prose.ts` judges. */
const TEST_FUNCTIONS = new Set(['describe', 'it', 'test', 'suite', 'bench']);

/** Whether `node` is the title of a test: the first argument to `it`, `describe` and friends. */
function isTestTitle(node: ts.Node): boolean {
  const call = node.parent;
  if (call === undefined || !ts.isCallExpression(call) || call.arguments[0] !== node) return false;
  let callee: ts.Expression = call.expression;
  for (;;) {
    if (ts.isIdentifier(callee)) return TEST_FUNCTIONS.has(callee.text);
    if (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
      callee = callee.expression;
    } else return false;
  }
}

/** Every token in the file that is not a comment or a test title, with its start and kind. */
function tokens(source: ts.SourceFile): { pos: number; text: string; identifier: boolean }[] {
  const found: { pos: number; text: string; identifier: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    // A TSDoc block is a comment, though the parser hands it over as nodes.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
      return;
    }
    if (isTestTitle(node)) return;
    const children = node.getChildren(source);
    if (children.length === 0) {
      const text = node.getText(source);
      if (WORD.test(text)) {
        const identifier = ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
        found.push({ pos: node.getStart(source), text, identifier });
      }
      return;
    }
    for (const child of children) visit(child);
  };
  visit(source);
  return found;
}

/**
 * Find names holding the word in one file: its tokens and its own path.
 *
 * @param filePath - Repo-relative path, used for reporting and kept-name scopes.
 * @param text - The file's contents.
 * @internal Exported for testing.
 */
export function scanCodeNames(filePath: string, text: string): Violation[] {
  const hit = (line: number, column: number, snippet: string): Violation => ({
    file: filePath,
    line,
    column,
    term: 'wifi',
    wave: CODE_NAMES_WAVE,
    issue: 'DOR-5598',
    snippet: snippet.trim().slice(0, 140),
  });
  const violations: Violation[] = [];
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  if (saysWord(name, filePath, false)) violations.push(hit(1, 1, `file name ${name}`));
  if (!WORD.test(text)) return violations;
  const kind = /x$/.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
  const lines = text.split('\n');
  for (const token of tokens(source)) {
    if (!saysWord(token.text, filePath, token.identifier)) continue;
    const at = source.getLineAndCharacterOfPosition(token.pos);
    violations.push(hit(at.line + 1, at.character + 1, lines[at.line] ?? ''));
  }
  return violations;
}

/**
 * Scan every source file under `roots`, tests included, for names holding the word.
 *
 * @param repoRoot - Repo root the roots are relative to.
 * @param roots - Repo-relative folders to scan.
 */
export function runCodeNamesScan(repoRoot: string, roots: string[]): Violation[] {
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
        violations.push(...scanCodeNames(relPath, readFileSync(full, 'utf8')));
      }
    }
  };
  for (const root of roots) walk(join(repoRoot, root));
  return violations;
}
