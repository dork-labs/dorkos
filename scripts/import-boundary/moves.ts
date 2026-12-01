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
 * @module scripts/import-boundary/moves
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  COMPOSITION_ROOTS,
  domainOf,
  PORTS,
} from '../../apps/server/eslint-rules/import-boundary.js';
import { inServices, isTestPath } from '../../apps/server/eslint-rules/computer-wall.js';

/** Where moves are declared, relative to the root. */
export const MOVES_PATH = 'apps/server/eslint-rules/import-boundary.moves.json';

const SERVICES = 'apps/server/src/services';

/** One declared move. */
export interface Move {
  /** The old folder, as a path under `services/` (`session/private-messages`). */
  from: string;
  /** The domain its files now make (`private-messages`, or `core/x`). */
  to: string;
  /** The ticket that made the move. */
  ticket: string;
}

/** Each pair (`from -> to`) to its number of statements. */
type Edges = Record<string, number>;

/** A move entry that cannot be honoured, with why. */
export interface MoveProblem {
  /** The entry, `from => to`. */
  move: string;
  /** What is wrong, in words a person can act on. */
  detail: string;
}

/**
 * The declared moves, or none when the file is absent.
 *
 * @param root - The tree to read.
 */
export function readMoves(root: string): Move[] {
  let text: string;
  try {
    text = readFileSync(join(root, MOVES_PATH), 'utf8');
  } catch {
    return [];
  }
  return parseMoves(text);
}

/** The role that owns what a move means, named in a stale entry's warning. */
export const MOVES_OWNER = 'architecture (t1m)';

/**
 * The moves a moves file declares.
 *
 * @param text - The file's text.
 */
export function parseMoves(text: string): Move[] {
  const moves = (JSON.parse(text) as { moves?: unknown }).moves;
  if (!Array.isArray(moves)) throw new Error(`${MOVES_PATH} has no moves list`);
  return moves.map((m: Partial<Move>, i) => {
    if (typeof m.from !== 'string' || typeof m.to !== 'string' || typeof m.ticket !== 'string')
      throw new Error(`${MOVES_PATH}: entry ${i} needs "from", "to" and "ticket"`);
    return { from: m.from, to: m.to, ticket: m.ticket };
  });
}

/** Whether a path under `services/` is the folder `prefix` or inside it. */
const under = (rel: string, prefix: string) => rel === prefix || rel.startsWith(`${prefix}/`);

/**
 * The domain of a path with each move applied: a file under a move's old folder is in its new
 * domain.
 *
 * @param path - An absolute path.
 * @param moves - The moves to apply.
 */
export function movedDomainOf(path: string, moves: readonly Move[]): string | null {
  const rel = inServices(path);
  if (rel === null) return null;
  return moves.find((m) => under(rel, m.from))?.to ?? domainOf(path);
}

const PORT_PATHS = new Set(PORTS.map((entry: { path: string }) => entry.path));
const ROOT_PATHS = new Set(COMPOSITION_ROOTS.map((entry: { path: string }) => entry.path));

/**
 * The pair one import makes with the moves applied: the rule's `edgeOf`, with each end's domain
 * read through {@link movedDomainOf}.
 *
 * @param file - The importing file, absolute.
 * @param specifier - The import's specifier, as written.
 * @param moves - The moves to apply.
 */
export function movedEdgeOf(
  file: string,
  specifier: string,
  moves: readonly Move[]
): string | null {
  if (!specifier.startsWith('.') || isTestPath(file)) return null;
  const from = movedDomainOf(file, moves);
  if (from === null || ROOT_PATHS.has(inServices(file) ?? '')) return null;
  const target = resolve(dirname(file), specifier);
  const to = movedDomainOf(target, moves);
  if (to === null || to === from || PORT_PATHS.has(inServices(target) ?? '')) return null;
  return `${from} -> ${to}`;
}

/** A file of the base tree: its path relative to the root, and its text. */
export interface TreeFile {
  path: string;
  text: string;
}

/** Every non-test `.ts` or `.tsx` file under `services/` at `ref`, with its text. */
function filesAt(root: string, ref: string): TreeFile[] {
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
  const files: TreeFile[] = [];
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
 * @param root - This checkout.
 * @param files - The tree's non-test files under `services/`.
 * @param moves - The moves to apply.
 * @param specifiersOf - The statements of a file that carry code (the checker's reader).
 */
export function countBoth(
  root: string,
  files: readonly TreeFile[],
  moves: readonly Move[],
  specifiersOf: (fileName: string, text: string) => string[]
): { plain: Edges; moved: Edges } {
  const plain: Edges = {};
  const moved: Edges = {};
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

/** What the move entries come to against a base. */
export interface MoveVerdict {
  /** The entries to apply. */
  live: Move[];
  /** Entries that fail the check. */
  problems: MoveProblem[];
  /** Stale entries the base already holds: ignored, and named so someone deletes them. */
  warnings: MoveProblem[];
}

const sameMove = (a: Move, b: Move) => a.from === b.from && a.to === b.to && a.ticket === b.ticket;

/**
 * What each move entry comes to, given the base and this tree.
 *
 * - **Stale** (the base already has its new domain): ignored with a warning when the base's moves
 *   file holds the same entry; a problem when this pull request adds or edits it.
 * - **Live**: applied, and a problem when it names no ticket, when its old folder is not in the
 *   base, or when its old folder still holds files here (a move leaves nothing behind).
 *
 * @param moves - The declared moves.
 * @param baseMoves - The moves the base's file declares.
 * @param basePaths - The base's files, as paths under `services/`.
 * @param baseDomains - The domains the base's files are in.
 * @param herePaths - This tree's files, as paths under `services/`.
 */
export function judgeMoves(
  moves: readonly Move[],
  baseMoves: readonly Move[],
  basePaths: readonly string[],
  baseDomains: ReadonlySet<string | null>,
  herePaths: readonly string[]
): MoveVerdict {
  const verdict: MoveVerdict = { live: [], problems: [], warnings: [] };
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
 * @param before - The base's baseline.
 * @param plain - The base tree's pairs as written.
 * @param moved - The base tree's pairs with the moves applied.
 */
export function relabel(before: Edges, plain: Edges, moved: Edges): Edges {
  const edges: Edges = { ...before };
  for (const pair of new Set([...Object.keys(plain), ...Object.keys(moved)])) {
    const n = (edges[pair] ?? 0) + (moved[pair] ?? 0) - (plain[pair] ?? 0);
    if (n > 0) edges[pair] = n;
    else delete edges[pair];
  }
  return edges;
}

/**
 * The base's baseline with the live moves applied ({@link relabel}), and what the entries come to
 * ({@link judgeMoves}). With no moves declared, the base's baseline as it is.
 *
 * @param root - This checkout.
 * @param ref - The base commit.
 * @param before - The base's baseline.
 * @param specifiersOf - The statements of a file that carry code (the checker's reader).
 */
export function movedBase(
  root: string,
  ref: string,
  before: Edges,
  specifiersOf: (fileName: string, text: string) => string[]
): { edges: Edges; problems: MoveProblem[]; warnings: MoveProblem[] } {
  const moves = readMoves(root);
  if (moves.length === 0) return { edges: before, problems: [], warnings: [] };
  const base = filesAt(root, ref);
  const rel = (p: string) => p.slice(SERVICES.length + 1);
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

/** The moves the base's file declares; none when the base has no such file. */
function movesAt(root: string, ref: string): Move[] {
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
