/**
 * The owner-checks baseline's own rules (spec `member-checks` §11, DOR-5331):
 * its shape, how measured counts compare with it, what `--base` refuses and
 * what `--update` writes. The counting is `check-owner-checks.ts`, which reads
 * and writes the baseline only through this module.
 *
 * @module scripts/owner-checks/owner-checks-baseline
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The server package, relative to the root. */
export const SERVER = 'apps/server';

/** Where the baseline lives, relative to the root. */
export const BASELINE_PATH = `${SERVER}/eslint-rules/owner-checks.baseline.json`;

/** The classes a site can have (spec §8.1), and the definitions. */
type SiteClass = 'a' | 'b' | 'c' | 'd' | 'e' | 'definition';

/**
 * One classed entry: how many sites of one name in one file share a class.
 *
 * @internal Exported for testing.
 */
export interface Entry {
  /** The class (§8.1): `a` and `d` in `counted`; `b`, `c`, `e` and `definition` in `allowed`. */
  class: SiteClass;
  /** How many sites. */
  n: number;
  /** For a `counted` entry: the build step that moves it (spec §17). */
  step?: string;
  /** One line: what the check guards, and why it has this class. */
  reason: string;
}

/** File (relative to `apps/server/src`) → counted name → its entries. */
type Section = Record<string, Record<string, Entry[]>>;

/** The baseline file. */
export interface Baseline {
  /** Why the file exists and how to change it, for whoever opens it. */
  $comment: string;
  /** The sites still to move: classes `a` and `d`. Only falls; empty after G12. */
  counted: Section;
  /** The sites that stay: classes `b`, `c`, `e` and `definition`. Only falls. */
  allowed: Section;
}

/** One reason the check fails. */
export interface Finding {
  /** Which rule of the ratchet was broken. */
  kind: 'grew' | 'new' | 'stale' | 'raised';
  /** The file, relative to `apps/server/src`. */
  file: string;
  /** The counted name. */
  name: string;
  /** Its count now, or the raised entry's number. */
  count?: number;
  /** The number the baseline (or, for `raised`, the base) holds for it. */
  baseline?: number;
  /** For `raised`: the section and class of the entry. */
  entry?: string;
}

/** A thrown failure that means "could not measure", exit 2. */
export class OwnerChecksError extends Error {}

const COMMENT =
  "The owner-checks ratchet (apps/server/eslint-rules/owner-checks.js, scripts/owner-checks/check-owner-checks.ts; spec member-checks §11, DOR-5331). Every owner test in apps/server/src, per file and name, by resolved binding. `counted`: classes a (a member check, moved to memberMay) and d (this computer's own things, moved to the computer-owner check), each with the step that moves it; only falls, empty after G12. `allowed`: classes b (front door), c (place), e (who is calling) and definition; they stay, and only fall. Run `pnpm check:owner-checks -- --update` after removing owner tests; never raise or add an entry by hand. An `allowed` entry may move between files when the total for its class and name across all files does not grow (DOR-4978). Security reads every change to this file.";

const COUNTED_CLASSES: readonly SiteClass[] = ['a', 'd'];
const ALLOWED_CLASSES: readonly SiteClass[] = ['b', 'c', 'e', 'definition'];

/** Every entry's total for each `file|name`, both sections together. */
function totals(baseline: Pick<Baseline, 'counted' | 'allowed'>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const section of [baseline.counted, baseline.allowed]) {
    for (const [file, names] of Object.entries(section)) {
      for (const [name, entries] of Object.entries(names)) {
        const key = `${file}|${name}`;
        out[key] = (out[key] ?? 0) + entries.reduce((sum, e) => sum + e.n, 0);
      }
    }
  }
  return out;
}

/**
 * Compare measured counts with the baseline, file by file and name by name.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline.
 */
export function compare(
  counts: Record<string, number>,
  baseline: Pick<Baseline, 'counted' | 'allowed'>
): Finding[] {
  const held = totals(baseline);
  const findings: Finding[] = [];
  for (const [key, count] of Object.entries(counts)) {
    const [file, name] = split(key);
    const entry = held[key];
    if (entry === undefined) findings.push({ kind: 'new', file, name, count });
    else if (count > entry) findings.push({ kind: 'grew', file, name, count, baseline: entry });
    else if (count < entry) findings.push({ kind: 'stale', file, name, count, baseline: entry });
  }
  for (const [key, entry] of Object.entries(held)) {
    if (!(key in counts)) {
      const [file, name] = split(key);
      findings.push({ kind: 'stale', file, name, count: 0, baseline: entry });
    }
  }
  return findings;
}

/**
 * Entries the baseline raised against its base, in either section: an entry
 * (file, name, class) higher than before, or one the base did not have.
 *
 * One narrow exception (Security t2d, C6): an entry the base lacked is a move,
 * not an addition, when its group (the same section, file, class and, for
 * `counted`, step) sums no higher across names than at base. So a read that
 * only changed its name in the same file passes; a move across files, classes
 * or steps, or a rename that grows, is still raised.
 *
 * And one more (Security, DOR-4978): an `allowed` entry the base lacked is a
 * move between files when the total for its class and name across every file
 * in `allowed` is no higher than at base. A move that changes class or name, or
 * any `counted` move across files, is still raised.
 *
 * A file git renamed since the base keeps its entries (architecture, DOR-5598):
 * when this tree has no entry under the old name and the base none under the
 * new one, the base's entries are read under the new name. So a rename with
 * the same entries passes, and an entry it adds or raises is still raised.
 *
 * @param current - The baseline on this tree.
 * @param before - The baseline on the base tree.
 * @param renames - Old file to new file, under `src`, as {@link renamesSince} reads them.
 */
export function raisedAgainst(
  current: Pick<Baseline, 'counted' | 'allowed'>,
  before: Pick<Baseline, 'counted' | 'allowed'>,
  renames: Record<string, string> = {}
): Finding[] {
  const base = withRenames(current, before, renames);
  const findings: Finding[] = [];
  const nowSums = groupSums(current);
  const baseSums = groupSums(base);
  const nowTotals = allowedTotals(current);
  const baseTotals = allowedTotals(base);
  for (const section of ['counted', 'allowed'] as const) {
    for (const [file, names] of Object.entries(current[section])) {
      for (const [name, entries] of Object.entries(names)) {
        for (const entry of entries) {
          const before = base[section][file]?.[name]?.find((e) => e.class === entry.class);
          const group = groupKey(section, file, entry);
          const total = `${entry.class}|${name}`;
          const acrossFiles =
            section === 'allowed' && (nowTotals[total] ?? 0) <= (baseTotals[total] ?? 0);
          const sameFile = (nowSums[group] ?? 0) <= (baseSums[group] ?? 0);
          const moved = !before && (sameFile || acrossFiles);
          if ((!before && !moved) || (before && entry.n > before.n)) {
            findings.push({
              kind: 'raised',
              file,
              name,
              count: entry.n,
              ...(before ? { baseline: before.n } : {}),
              entry: `${section} ${entry.class}`,
            });
          }
        }
      }
    }
  }
  return findings;
}

/** The base baseline with each renamed file's entries filed under its new name. */
function withRenames(
  current: Pick<Baseline, 'counted' | 'allowed'>,
  base: Pick<Baseline, 'counted' | 'allowed'>,
  renames: Record<string, string>
): Pick<Baseline, 'counted' | 'allowed'> {
  const move = (section: 'counted' | 'allowed'): Section => {
    const next: Section = { ...base[section] };
    for (const [from, to] of Object.entries(renames)) {
      const entries = next[from];
      if (!entries || from in current[section] || to in next) continue;
      next[to] = entries;
      delete next[from];
    }
    return next;
  };
  return { counted: move('counted'), allowed: move('allowed') };
}

/**
 * The server files git records as renamed between `ref` and `HEAD`, old to
 * new, relative to `src`. A copy or an add is not a rename.
 *
 * @param root - The repository root.
 * @param ref - The base commit.
 */
export function renamesSince(root: string, ref: string): Record<string, string> {
  const src = `${SERVER}/src/`;
  const out = execFileSync(
    'git',
    ['diff', '-M', '--name-status', `${ref}..HEAD`, '--', `${SERVER}/src`],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const renames: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const [status, from, to] = line.split('\t');
    if (!status?.startsWith('R') || !from?.startsWith(src) || !to?.startsWith(src)) continue;
    renames[from.slice(src.length)] = to.slice(src.length);
  }
  return renames;
}

/** A group for {@link raisedAgainst}'s move rule: section, file, class and, for `counted`, step. */
function groupKey(section: 'counted' | 'allowed', file: string, entry: Entry): string {
  return [section, file, entry.class, section === 'counted' ? (entry.step ?? '') : ''].join('|');
}

/** Each `allowed` class and name's total across every file, for the cross-file move rule. */
function allowedTotals(baseline: Pick<Baseline, 'allowed'>): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const names of Object.values(baseline.allowed)) {
    for (const [name, entries] of Object.entries(names)) {
      for (const entry of entries) {
        const key = `${entry.class}|${name}`;
        totals[key] = (totals[key] ?? 0) + entry.n;
      }
    }
  }
  return totals;
}

/** Each group's total across names. */
function groupSums(baseline: Pick<Baseline, 'counted' | 'allowed'>): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const section of ['counted', 'allowed'] as const) {
    for (const [file, names] of Object.entries(baseline[section])) {
      for (const entries of Object.values(names)) {
        for (const entry of entries) {
          const key = groupKey(section, file, entry);
          sums[key] = (sums[key] ?? 0) + entry.n;
        }
      }
    }
  }
  return sums;
}

/**
 * The baseline after `--update`: each file and name lowered to its count,
 * `counted` entries first, then `allowed`; entries at zero removed; nothing
 * raised and nothing added.
 *
 * @param counts - What {@link measure} found.
 * @param baseline - The committed baseline.
 */
export function lowered(counts: Record<string, number>, baseline: Baseline): Baseline {
  const held = totals(baseline);
  const surplus: Record<string, number> = {};
  for (const [key, entry] of Object.entries(held))
    surplus[key] = Math.max(0, entry - (counts[key] ?? 0));
  const lower = (section: Section): Section => {
    const next: Section = {};
    for (const [file, names] of Object.entries(section)) {
      for (const [name, entries] of Object.entries(names)) {
        const key = `${file}|${name}`;
        const kept: Entry[] = [];
        for (const entry of entries) {
          const cut = Math.min(entry.n, surplus[key] ?? 0);
          surplus[key] = (surplus[key] ?? 0) - cut;
          if (entry.n - cut > 0) kept.push({ ...entry, n: entry.n - cut });
        }
        if (kept.length) (next[file] ??= {})[name] = kept;
      }
    }
    return sortSection(next);
  };
  const counted = lower(baseline.counted);
  const allowed = lower(baseline.allowed);
  return { $comment: COMMENT, counted, allowed };
}

/**
 * One line a person can act on.
 *
 * @param f - The finding.
 */
export function describe(f: Finding): string {
  const at = `${f.file}: ${f.name}`;
  switch (f.kind) {
    case 'grew':
      return `${at} ${f.count} (baseline ${f.baseline}). A check of space data asks memberMay about a named action (spec member-checks §7.2); do not add an owner test.`;
    case 'new':
      return `${at} ${f.count}, and this file had none. An owner test needs a class: move a check of space data to memberMay; anything else needs a reviewed entry Security reads.`;
    case 'stale':
      return f.count === 0
        ? `${at}: none left. Run \`pnpm check:owner-checks -- --update\` to drop it from the baseline.`
        : `${at} down to ${f.count} (baseline ${f.baseline}). Run \`pnpm check:owner-checks -- --update\` to lock that in.`;
    case 'raised':
      return f.baseline === undefined
        ? `${at}: ${f.entry} entry added to the baseline. Entries are never added by hand.`
        : `${at}: ${f.entry} entry raised from ${f.baseline} to ${f.count}. The baseline only goes down.`;
  }
}

/**
 * The totals a person reads: each section's sum, by class.
 *
 * @param baseline - The baseline to sum.
 */
export function summary(baseline: Pick<Baseline, 'counted' | 'allowed'>): string {
  const sum = (section: Section, classes: readonly SiteClass[]) => {
    const by = Object.fromEntries(classes.map((c) => [c, 0])) as Record<string, number>;
    for (const names of Object.values(section))
      for (const entries of Object.values(names)) for (const e of entries) by[e.class]! += e.n;
    const all = Object.values(by).reduce((a, b) => a + b, 0);
    return `${all} (${classes.map((c) => `${c} ${by[c]}`).join(', ')})`;
  };
  return `counted ${sum(baseline.counted, COUNTED_CLASSES)}, allowed ${sum(baseline.allowed, ALLOWED_CLASSES)}`;
}

function split(key: string): [string, string] {
  const at = key.lastIndexOf('|');
  return [key.slice(0, at), key.slice(at + 1)];
}

/** A record with its keys in sorted order. */
export function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

function sortSection(section: Section): Section {
  return Object.fromEntries(
    Object.entries(section)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, names]) => [file, sortKeys(names)])
  );
}

/**
 * Read and validate a baseline's text.
 *
 * @param text - The file's text.
 * @param where - Where it came from, for messages.
 */
export function readBaseline(text: string, where: string): Baseline {
  let parsed: Partial<Baseline>;
  try {
    parsed = JSON.parse(text) as Partial<Baseline>;
  } catch {
    throw new OwnerChecksError(`${where} is not valid JSON`);
  }
  for (const section of ['counted', 'allowed'] as const) {
    const value = parsed[section];
    if (!value || typeof value !== 'object')
      throw new OwnerChecksError(`${where} has no ${section} map`);
    const classes = section === 'counted' ? COUNTED_CLASSES : ALLOWED_CLASSES;
    for (const [file, names] of Object.entries(value)) {
      for (const [name, entries] of Object.entries(names)) {
        const ok =
          Array.isArray(entries) &&
          entries.length > 0 &&
          entries.every(
            (e) =>
              classes.includes(e.class) &&
              Number.isInteger(e.n) &&
              e.n > 0 &&
              typeof e.reason === 'string' &&
              e.reason.trim() !== '' &&
              (section === 'allowed' || (typeof e.step === 'string' && e.step !== ''))
          ) &&
          new Set(entries.map((e) => e.class)).size === entries.length;
        if (!ok) {
          throw new OwnerChecksError(
            `${where}: ${section} ${file} ${name} must be entries of one class each (${classes.join(', ')}), a whole n above 0 and a reason${section === 'counted' ? ', and the step that moves it' : ''}`
          );
        }
      }
    }
  }
  return {
    $comment: parsed.$comment ?? COMMENT,
    counted: parsed.counted!,
    allowed: parsed.allowed!,
  };
}

/**
 * Write a baseline, sorted, with its comment.
 *
 * @param root - The tree to write into.
 * @param baseline - The baseline.
 */
export function writeBaseline(root: string, baseline: Pick<Baseline, 'counted' | 'allowed'>): void {
  const body: Baseline = {
    $comment: COMMENT,
    counted: sortSection(baseline.counted),
    allowed: sortSection(baseline.allowed),
  };
  writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(body, null, 2)}\n`);
}

/**
 * The baseline as it was at `ref`, or `null` when that tree had none. A ref
 * git cannot resolve is a failure to measure, never a skipped check.
 */
export function baselineAt(root: string, ref: string): Baseline | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
  } catch {
    throw new OwnerChecksError(`--base ${ref} is not a commit this checkout has`);
  }
  let text: string;
  try {
    text = execFileSync('git', ['show', `${ref}:${BASELINE_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
  return readBaseline(text, `${BASELINE_PATH} at ${ref}`);
}
