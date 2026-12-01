/**
 * A path's wildcards opened against the disk, as a shell opens them, inside the check's shared
 * work allowance (DOR-3300). Split from `shell-command.ts`, which reads the rest of a word.
 *
 * @module services/runtimes/claude-code/shell-guard/shell-wildcards
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';

/** What one entry of a listing costs, before matching its name. */
const ENTRY_COST = 64;
/** A wildcard match's cost is its name times its pattern, over this. */
const MATCH_COST_DIVISOR = 8;
/** What listing one folder costs. */
const LISTING_COST = 1_024;
/** The most paths one glob opens into before it counts as protected. */
const MAX_GLOB_RESULTS = 500;

/** One step of a wildcard pattern: `*`, or a test of one character. */
type WildcardStep = '*' | ((char: string) => boolean);

/**
 * Whether a range holds the same letters in every shell. Bash under a UTF-8 locale orders a < A < b,
 * so `[a-Z]` and `[:-~]` open into names they wouldn't by code point, and under `LC_ALL=C` they
 * don't. A shell's locale can't be read from here, so only forward ranges of digits or same-case
 * letters are read as written. Any other set may hold anything, because matching more only refuses.
 */
function ordersTheSameEverywhere(from: string, to: string): boolean {
  if (from > to) return false;
  return [/^[0-9]$/, /^[a-z]$/, /^[A-Z]$/].some((kind) => kind.test(from) && kind.test(to));
}

/** A `[…]` as a test of one lowercased character, and where it ends. No close means no set. */
function characterSet(
  segment: string,
  open: number
): { test: (char: string) => boolean; end: number } | undefined {
  let at = open + 1;
  const negate = segment[at] === '!' || segment[at] === '^';
  if (negate) at += 1;
  const first = at;
  const singles = new Set<string>();
  const ranges: [string, string][] = [];
  let anything = false;
  while (at < segment.length && (segment[at] !== ']' || at === first)) {
    if (['[:', '[.', '[='].some((form) => segment.startsWith(form, at))) {
      // Classes, collating symbols and equivalence classes depend on the shell and locale.
      // Skip the whole inner form; the outer set may hold anything, so matching more refuses.
      const close = segment.indexOf(`${segment[at + 1]}]`, at + 2);
      if (close === -1) throw new Error('Unclosed shell bracket form.');
      anything = true;
      at = close + 2;
      continue;
    }
    // Bash and zsh read `,-[` as a range, which holds `.`; skipping it as one here would need the
    // shell's rule for where the set then ends. Matching more only refuses.
    if (segment[at + 1] === '-' && segment[at + 2] === '[') anything = true;
    if (
      segment[at + 1] === '-' &&
      at + 2 < segment.length &&
      segment[at + 2] !== ']' &&
      segment[at + 2] !== '['
    ) {
      if (!ordersTheSameEverywhere(segment[at]!, segment[at + 2]!)) anything = true;
      ranges.push([segment[at]!, segment[at + 2]!]);
      at += 3;
    } else {
      singles.add(segment[at]!);
      at += 1;
    }
  }
  if (at >= segment.length) {
    if (anything) throw new Error('Unclosed shell bracket set.');
    // Zsh reads `[!]` as any one character, and the Mac's shell is zsh. Matching more only refuses.
    if (!negate) return undefined;
    return { test: () => true, end: segment[first] === ']' ? first : first - 1 };
  }
  // Negated too: a set that may hold anything may also leave anything out.
  if (anything) return { test: () => true, end: at };
  const member = (char: string): boolean =>
    singles.has(char) || ranges.some(([from, to]) => char >= from && char <= to);
  // Read against the pattern as written, so `Z-d` keeps its meaning. A shell tests the real
  // character, which is all a negated set needs; a plain set also tries both cases, because the
  // Mac's disk ignores case and matching more only refuses.
  const test = (char: string): boolean =>
    negate
      ? !member(char)
      : member(char) || member(char.toLowerCase()) || member(char.toUpperCase());
  return { test, end: at };
}

/** A path's wildcards as steps for one name. Plain letters match in either case. */
function wildcardSteps(segment: string): WildcardStep[] {
  const steps: WildcardStep[] = [];
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i]!;
    if (char === '*') {
      if (steps.at(-1) !== '*') steps.push('*');
    } else if (char === '?') {
      steps.push(() => true);
    } else {
      // Otherwise a `[` with no close is a plain `[`, as in a shell.
      const set = char === '[' ? characterSet(segment, i) : undefined;
      if (set) i = set.end;
      const lower = char.toLowerCase();
      steps.push(set ? set.test : (other) => other.toLowerCase() === lower);
    }
  }
  return steps;
}

/**
 * Whether a name fits a pattern. A regex here backtracked: four stars on a long file name an agent
 * made itself took 24 s in the server. This only ever goes back to the last star, so it does at most
 * name × pattern steps, which the caller charges for.
 */
function matchesWildcard(name: string, steps: readonly WildcardStep[]): boolean {
  let at = 0;
  let step = 0;
  let star = -1;
  let mark = 0;
  while (at < name.length) {
    const current = steps[step];
    if (current === '*') {
      star = step;
      step += 1;
      mark = at;
    } else if (current !== undefined && current(name[at]!)) {
      at += 1;
      step += 1;
    } else if (star !== -1) {
      step = star + 1;
      mark += 1;
      at = mark;
    } else {
      return false;
    }
  }
  while (steps[step] === '*') step += 1;
  return step === steps.length;
}

/** The check's shared work allowance. `false` once it is spent. */
export interface WorkBudget {
  spend: (cost: number) => boolean;
}

/** Every folder at or below `base`, for a `**`. `false` when the command's budget runs out. */
function foldersBelow(base: string, seen: Set<string>, budget: WorkBudget): boolean {
  const pending = [base];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    if (!budget.spend(LISTING_COST)) return false;
    try {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.isDirectory()) pending.push(path.join(current, entry.name));
      }
    } catch {
      // Not a folder, or not readable: nothing below it.
    }
  }
  return true;
}

/**
 * Open a path's wildcards against the disk. `null` when it opens into too much to check.
 *
 * @param target - An absolute path, wildcards and all.
 * @param options - Whether a `*` takes dot files, and the names worth keeping past the cap.
 * @param options.dotFiles - Whether a `*` takes dot files.
 * @param options.keep - For a write: the only names worth keeping when there are too many.
 * @param budget - The check's shared work allowance.
 */
export function openGlob(
  target: string,
  options: { dotFiles: boolean; keep?: (found: string) => boolean },
  budget: WorkBudget
): string[] | null {
  if (!/[*?[]/.test(target)) return [target];
  const { dotFiles, keep } = options;
  const { root } = path.parse(target);
  let found = [root];
  const segments = target.slice(root.length).split(path.sep).filter(Boolean);
  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    if (segment === '**') {
      const folders = new Set<string>();
      for (const base of found) if (!foldersBelow(base, folders, budget)) return null;
      found = [...folders];
      continue;
    }
    if (!/[*?[]/.test(segment)) {
      found = found.map((base) => path.join(base, segment));
      continue;
    }
    const steps = wildcardSteps(segment);
    const next: string[] = [];
    for (const base of found) {
      if (!budget.spend(LISTING_COST)) return null;
      try {
        for (const name of readdirSync(base)) {
          // The pattern's length, not its steps: one `[…]` is one step however many ranges it holds.
          const cost = ENTRY_COST + (name.length * segment.length) / MATCH_COST_DIVISOR;
          if (!budget.spend(cost)) return null;
          if (!dotFiles && name.startsWith('.') && !segment.startsWith('.')) continue;
          if (matchesWildcard(name, steps)) next.push(path.join(base, name));
        }
      } catch {
        // Not a folder, or not readable: no match here.
      }
      if (next.length > MAX_GLOB_RESULTS && !(last && keep)) return null;
    }
    // `rm build/*` in a big folder: only the names that could matter have to fit.
    found = last && keep && next.length > MAX_GLOB_RESULTS ? next.filter(keep) : next;
    if (found.length > MAX_GLOB_RESULTS) return null;
  }
  return found;
}
