/**
 * A declared folder move for the services import boundary (DOR-4924): the one way a pull request
 * may give a folder its own domain without its pairs reading as "added by hand".
 *
 * A move is neutral when, with the moved files counted under their new domain on BOTH sides of the
 * comparison, no pair is new and no count is higher. So with `--base`, each declared move re-reads
 * the base tree with the files under its old path counted as its new domain, and the normal raised
 * test runs against that. The same statements under a new label pass; one real import more fails.
 *
 * A move is declared in a committed file beside the baseline (`import-boundary.moves.json`), never
 * in a flag. An entry is honoured only while the base does not yet have the new domain: it serves
 * the one pull request that makes the move. Once the move has landed the entry is stale. A stale
 * entry the base already holds is ignored with a warning naming its owner, so it never blocks a
 * pull request that did not touch it; it is deleted in the move's follow-up or the weekly ratchet
 * pass. Only a pull request that adds or edits an entry already stale against the base fails.
 *
 * Plain JavaScript with JSDoc types, like `../lib/gate-help.mjs`: the checker runs under Node's
 * own TypeScript support, which needs a `.ts` import, while the server's typecheck, which also
 * reads the checker, refuses one.
 *
 * @module scripts/import-boundary/moves
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inServices, isTestPath } from '../../apps/server/eslint-rules/computer-wall.js';
import {
  COMPOSITION_ROOTS,
  domainOf,
  PORTS,
} from '../../apps/server/eslint-rules/import-boundary.js';

/** Where moves are declared, relative to the root. */
const MOVES_PATH = 'apps/server/eslint-rules/import-boundary.moves.json';

/** The role that owns what a move means, named in a stale entry's warning. */
const MOVES_OWNER = 'architecture (t1m)';

const SERVICES = 'apps/server/src/services';

/**
 * One declared move.
 *
 * @typedef {object} Move
 * @property {string} from - The old folder, as a path under `services/` (`session/private-messages`),
 *   or one file with its extension (`core/usage-reporter.ts`).
 * @property {string} to - The domain its files now make (`private-messages`, or `core/x`).
 * @property {string} ticket - The ticket that made the move.
 */

/**
 * A move entry that cannot be honoured, or a stale one, with why.
 *
 * @typedef {object} MoveProblem
 * @property {string} move - The entry, `from => to`.
 * @property {string} detail - What is wrong, in words a person can act on.
 */

/**
 * A file of a tree: its path relative to the root, and its text.
 *
 * @typedef {object} TreeFile
 * @property {string} path - Relative to the root.
 * @property {string} text - Its source.
 */

/**
 * What the move entries come to against a base.
 *
 * @typedef {object} MoveVerdict
 * @property {Move[]} live - The entries to apply.
 * @property {MoveProblem[]} problems - Entries that fail the check.
 * @property {MoveProblem[]} warnings - Stale entries the base already holds: ignored, and named.
 */

/** @typedef {Record<string, number>} Edges Each pair (`from -> to`) to its number of statements. */

/** @typedef {(fileName: string, text: string) => string[]} SpecifiersOf The checker's reader. */

/**
 * The declared moves, or none when the file is absent.
 *
 * @param {string} root - The tree to read.
 * @returns {Move[]}
 */
function readMoves(root) {
  let text;
  try {
    text = readFileSync(join(root, MOVES_PATH), 'utf8');
  } catch {
    return [];
  }
  return parseMoves(text);
}

/**
 * The moves a moves file declares.
 *
 * @param {string} text - The file's text.
 * @returns {Move[]}
 */
function parseMoves(text) {
  const moves = JSON.parse(text)?.moves;
  if (!Array.isArray(moves)) throw new Error(`${MOVES_PATH} has no moves list`);
  return moves.map((m, i) => {
    if (typeof m?.from !== 'string' || typeof m.to !== 'string' || typeof m.ticket !== 'string')
      throw new Error(`${MOVES_PATH}: entry ${i} needs "from", "to" and "ticket"`);
    return { from: m.from, to: m.to, ticket: m.ticket };
  });
}

/**
 * Whether a path under `services/` is the folder `prefix` or inside it.
 *
 * @param {string} rel - A path under `services/`.
 * @param {string} prefix - A folder under `services/`.
 */
const under = (rel, prefix) => rel === prefix || rel.startsWith(`${prefix}/`);

/**
 * A move's old path the way `inServices` spells a file: an entry for one file (`core/x.ts`) loses
 * its extension; a folder entry is unchanged.
 *
 * @param {string} from - A move's `from`.
 */
const fromKey = (from) => from.replace(/\.(?:[cm]?js|tsx?)$/u, '');

/**
 * The domain of a path with each move applied: a file under a move's old folder, or the one file
 * a move names, is in its new domain.
 *
 * @param {string} path - An absolute path.
 * @param {readonly Move[]} moves - The moves to apply.
 * @returns {string | null}
 */
function movedDomainOf(path, moves) {
  const rel = inServices(path);
  if (rel === null) return null;
  return moves.find((m) => under(rel, fromKey(m.from)))?.to ?? domainOf(path);
}

const PORT_PATHS = new Set(PORTS.map((entry) => entry.path));
const ROOT_PATHS = new Set(COMPOSITION_ROOTS.map((entry) => entry.path));

/**
 * The pair one import makes with the moves applied: the rule's `edgeOf`, with each end's domain
 * read through {@link movedDomainOf}.
 *
 * @param {string} file - The importing file, absolute.
 * @param {string} specifier - The import's specifier, as written.
 * @param {readonly Move[]} moves - The moves to apply.
 * @returns {string | null}
 * @internal Exported for testing.
 */
export function movedEdgeOf(file, specifier, moves) {
  if (!specifier.startsWith('.') || isTestPath(file)) return null;
  const from = movedDomainOf(file, moves);
  if (from === null || ROOT_PATHS.has(inServices(file) ?? '')) return null;
  const target = resolve(dirname(file), specifier);
  const to = movedDomainOf(target, moves);
  if (to === null || to === from || PORT_PATHS.has(inServices(target) ?? '')) return null;
  return `${from} -> ${to}`;
}

/**
 * Every non-test `.ts` or `.tsx` file under `services/` at `ref`, with its text.
 *
 * @param {string} root - This checkout.
 * @param {string} ref - The commit to read.
 * @returns {TreeFile[]}
 */
function filesAt(root, ref) {
  const paths = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', ref, '--', SERVICES], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((p) => /\.tsx?$/u.test(p) && !isTestPath(p));
  // One `git cat-file --batch` for all of them: a process per file is minutes on this tree.
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: paths.map((p) => `${ref}:${p}`).join('\n') + '\n',
    maxBuffer: 512 * 1024 * 1024,
  });
  /** @type {TreeFile[]} */
  const files = [];
  let at = 0;
  for (const path of paths) {
    const eol = out.indexOf(10, at);
    const size = Number(out.subarray(at, eol).toString('utf8').split(' ')[2]);
    files.push({ path, text: out.subarray(eol + 1, eol + 1 + size).toString('utf8') });
    at = eol + 1 + size + 1;
  }
  return files;
}

/**
 * Count a tree's pairs twice, as written and with the moves applied. Each file is placed at its
 * path in this checkout, so its imports resolve the way the rule resolves them here.
 *
 * @param {string} root - This checkout.
 * @param {readonly TreeFile[]} files - The tree's non-test files under `services/`.
 * @param {readonly Move[]} moves - The moves to apply.
 * @param {SpecifiersOf} specifiersOf - The statements of a file that carry code.
 * @returns {{ plain: Edges, moved: Edges }}
 * @internal Exported for testing.
 */
export function countBoth(root, files, moves, specifiersOf) {
  /** @type {Edges} */
  const plain = {};
  /** @type {Edges} */
  const moved = {};
  for (const file of files) {
    const absolute = resolve(root, file.path);
    for (const specifier of specifiersOf(absolute, file.text)) {
      const a = movedEdgeOf(absolute, specifier, []);
      if (a) plain[a] = (plain[a] ?? 0) + 1;
      const b = movedEdgeOf(absolute, specifier, moves);
      if (b) moved[b] = (moved[b] ?? 0) + 1;
    }
  }
  return { plain, moved };
}

/**
 * Whether two entries are the same move.
 *
 * @param {Move} a - One entry.
 * @param {Move} b - The other.
 */
const sameMove = (a, b) => a.from === b.from && a.to === b.to && a.ticket === b.ticket;

/**
 * What each move entry comes to, given the base and this tree.
 *
 * - **Stale** (the base already has its new domain): ignored with a warning when the base's moves
 *   file holds the same entry; a problem when this pull request adds or edits it.
 * - **Live**: applied, and a problem when it names no ticket, when its old folder is not in the
 *   base, or when its old folder still holds files here (a move leaves nothing behind).
 *
 * @param {readonly Move[]} moves - The declared moves.
 * @param {readonly Move[]} baseMoves - The moves the base's file declares.
 * @param {readonly string[]} basePaths - The base's files, as paths under `services/`.
 * @param {ReadonlySet<string | null>} baseDomains - The domains the base's files are in.
 * @param {readonly string[]} herePaths - This tree's files, as paths under `services/`.
 * @returns {MoveVerdict}
 * @internal Exported for testing.
 */
export function judgeMoves(moves, baseMoves, basePaths, baseDomains, herePaths) {
  /** @type {MoveVerdict} */
  const verdict = { live: [], problems: [], warnings: [] };
  for (const m of moves) {
    const move = `${m.from} => ${m.to}`;
    if (baseDomains.has(m.to)) {
      if (baseMoves.some((b) => sameMove(b, m)))
        verdict.warnings.push({
          move,
          detail: `stale: the base already has domain ${m.to}, so it is ignored; delete it (owner: ${MOVES_OWNER})`,
        });
      else
        verdict.problems.push({
          move,
          detail: `added or edited here, but the base already has domain ${m.to}: a move is declared only in the pull request that makes it`,
        });
      continue;
    }
    verdict.live.push(m);
    if (!m.ticket.trim()) verdict.problems.push({ move, detail: 'names no ticket' });
    if (!basePaths.some((p) => under(p, m.from)))
      verdict.problems.push({ move, detail: `the base has no services/${m.from}/ to move` });
    if (herePaths.some((p) => under(p, m.from)))
      verdict.problems.push({
        move,
        detail: `services/${m.from}/ still holds files here: a move leaves nothing behind`,
      });
  }
  return verdict;
}

/**
 * The base's baseline shifted by exactly what the moves change in the base tree: each pair's count
 * with the moves, minus its count without. A move so relabels statements and adds nothing.
 *
 * @param {Edges} before - The base's baseline.
 * @param {Edges} plain - The base tree's pairs as written.
 * @param {Edges} moved - The base tree's pairs with the moves applied.
 * @returns {Edges}
 * @internal Exported for testing.
 */
export function relabel(before, plain, moved) {
  /** @type {Edges} */
  const edges = { ...before };
  for (const pair of new Set([...Object.keys(plain), ...Object.keys(moved)])) {
    const n = (edges[pair] ?? 0) + (moved[pair] ?? 0) - (plain[pair] ?? 0);
    if (n > 0) edges[pair] = n;
    else delete edges[pair];
  }
  return edges;
}

/**
 * The moves the base's file declares; none when the base has no such file.
 *
 * @param {string} root - This checkout.
 * @param {string} ref - The base commit.
 * @returns {Move[]}
 */
function movesAt(root, ref) {
  try {
    const text = execFileSync('git', ['show', `${ref}:${MOVES_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseMoves(text);
  } catch {
    return [];
  }
}

/**
 * The base's baseline with the live moves applied ({@link relabel}), and what the entries come to
 * ({@link judgeMoves}). With no moves declared, the base's baseline as it is.
 *
 * @param {string} root - This checkout.
 * @param {string} ref - The base commit.
 * @param {Edges} before - The base's baseline.
 * @param {SpecifiersOf} specifiersOf - The statements of a file that carry code.
 * @returns {{ edges: Edges, problems: MoveProblem[], warnings: MoveProblem[] }}
 */
export function movedBase(root, ref, before, specifiersOf) {
  const moves = readMoves(root);
  if (moves.length === 0) return { edges: before, problems: [], warnings: [] };
  const base = filesAt(root, ref);
  /** @param {string} p - A path from the root. */
  const rel = (p) => p.slice(SERVICES.length + 1);
  const here = execFileSync('git', ['ls-files', '--', SERVICES], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const { live, problems, warnings } = judgeMoves(
    moves,
    movesAt(root, ref),
    base.map((f) => rel(f.path)),
    new Set(base.map((f) => domainOf(resolve(root, f.path)))),
    here.map(rel)
  );
  if (live.length === 0) return { edges: before, problems, warnings };
  const { plain, moved } = countBoth(root, base, live, specifiersOf);
  return { edges: relabel(before, plain, moved), problems, warnings };
}
