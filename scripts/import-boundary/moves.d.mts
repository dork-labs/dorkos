/**
 * Types for `moves.mjs`, a declared folder move for the services import boundary (DOR-4924). See
 * that file for the rule.
 *
 * @module scripts/import-boundary/moves
 */

/** Where moves are declared, relative to the root. */
export const MOVES_PATH: string;

/** The role that owns what a move means, named in a stale entry's warning. */
export const MOVES_OWNER: string;

/** One declared move. */
export interface Move {
  /** The old folder, as a path under `services/` (`session/private-messages`). */
  from: string;
  /** The domain its files now make (`private-messages`, or `core/x`). */
  to: string;
  /** The ticket that made the move. */
  ticket: string;
}

/** A move entry that cannot be honoured, or a stale one, with why. */
export interface MoveProblem {
  /** The entry, `from => to`. */
  move: string;
  /** What is wrong, in words a person can act on. */
  detail: string;
}

/** A file of a tree: its path relative to the root, and its text. */
export interface TreeFile {
  /** Relative to the root. */
  path: string;
  /** Its source. */
  text: string;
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

/** Each pair (`from -> to`) to its number of statements. */
export type Edges = Record<string, number>;

/** The statements of a file that carry code (the checker's reader). */
export type SpecifiersOf = (fileName: string, text: string) => string[];

/**
 * The declared moves, or none when the file is absent.
 *
 * @param root - The tree to read.
 */
export function readMoves(root: string): Move[];

/**
 * The moves a moves file declares.
 *
 * @param text - The file's text.
 */
export function parseMoves(text: string): Move[];

/**
 * The domain of a path with each move applied.
 *
 * @param path - An absolute path.
 * @param moves - The moves to apply.
 */
export function movedDomainOf(path: string, moves: readonly Move[]): string | null;

/**
 * The pair one import makes with the moves applied.
 *
 * @param file - The importing file, absolute.
 * @param specifier - The import's specifier, as written.
 * @param moves - The moves to apply.
 */
export function movedEdgeOf(file: string, specifier: string, moves: readonly Move[]): string | null;

/**
 * Count a tree's pairs twice, as written and with the moves applied.
 *
 * @param root - This checkout.
 * @param files - The tree's non-test files under `services/`.
 * @param moves - The moves to apply.
 * @param specifiersOf - The statements of a file that carry code.
 */
export function countBoth(
  root: string,
  files: readonly TreeFile[],
  moves: readonly Move[],
  specifiersOf: SpecifiersOf
): { plain: Edges; moved: Edges };

/**
 * What each move entry comes to, given the base and this tree.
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
): MoveVerdict;

/**
 * The base's baseline shifted by exactly what the moves change in the base tree.
 *
 * @param before - The base's baseline.
 * @param plain - The base tree's pairs as written.
 * @param moved - The base tree's pairs with the moves applied.
 */
export function relabel(before: Edges, plain: Edges, moved: Edges): Edges;

/**
 * The base's baseline with the live moves applied, and what the entries come to.
 *
 * @param root - This checkout.
 * @param ref - The base commit.
 * @param before - The base's baseline.
 * @param specifiersOf - The statements of a file that carry code.
 */
export function movedBase(
  root: string,
  ref: string,
  before: Edges,
  specifiersOf: SpecifiersOf
): { edges: Edges; problems: MoveProblem[]; warnings: MoveProblem[] };
