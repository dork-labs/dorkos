/**
 * Invented values for the seed (DOR-5740): deterministic randomness, and a value for any column from
 * its type, its name and what the table's CHECK constraints allow. Nothing here comes from real data.
 *
 * @module scripts/release-qa/seed/values
 */

/** Start the sequence over: the same seed gives the same home, so a red row reproduces. */
export function setSeed(seed: number): void {
  state = seed >>> 0 || 1;
}

let state = 5740;
/** xorshift32: the same seed gives the same home, so a red row reproduces. */
export function rand(): number {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) / 0x100000000;
}
export const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
export const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const ALPHA = 'abcdefghijklmnopqrstuvwxyz';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const letters = (n: number) => Array.from({ length: n }, () => pick([...ALPHA])).join('');
export const DAY = 86_400_000;
/**
 * The seed's "now": the start of today, by the clock of the machine running the rows. Never a fixed
 * date: data ages a day every day after one, so retention sweeps (turn text after 30 days) would
 * delete more of it on every run and the upgrade rows would drift red on their own.
 */
export const NOW = Math.floor(Date.now() / DAY) * DAY;
/**
 * The window every invented time falls in. A real home's older turn text was swept long ago, so
 * nothing here is old enough for a retention sweep to take on the boots the rows compare.
 */
export const WINDOW_DAYS = 25;
export const when = () => NOW - Math.floor(rand() * WINDOW_DAYS * DAY);
/** A ULID-shaped id: a time inside the seed's window, then random Crockford characters. */
export function ulid(): string {
  let t = when();
  let out = '';
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  for (let i = 0; i < 16; i++) out += pick([...CROCKFORD]);
  return out;
}
export const words = (lo: number, hi: number) =>
  Array.from({ length: int(lo, hi) }, () => letters(int(2, 9))).join(' ');

export interface ColumnInfo {
  name: string;
  sqlType: string;
  notNull: boolean;
  pk: boolean;
  hasDefault: boolean;
  /** From Drizzle, when this checkout's schema knows the column. */
  enumValues?: readonly string[];
  dataType?: string;
  columnType?: string;
  mode?: string;
}

export interface ColumnRule {
  inList?: (string | number)[];
  json?: 'object' | 'array';
  maxLength?: number;
}

export const isTimeName = (n: string) =>
  n === 'at' || /(_at|_on|At)$/.test(n) || /(^|_)(time|date|expires|deadline)/.test(n);
export const isJsonName = (n: string) =>
  /(json|payload|meta|metadata|config|settings|data|source|links|change|options|params|args|details|context|state|body)$/.test(
    n
  );
export const isListName = (n: string) =>
  /(_ids|list|items|participants|tags|labels|on_behalf_of|scopes|abilities)$/.test(n);
/** Columns where a real home holds turns with no model. */
const NULL_MODEL = /(^|_)model$/;

/**
 * A home that has run for months is mostly history: its queues, receipts and runs have finished.
 * A `state`/`status` column takes a finished value when the list has one, because an invented
 * in-flight row (a message "dispatching", a run "running") is work the next boot would try to
 * resume against live state the seed cannot make consistent. Other lists pick freely.
 */
const FINISHED =
  /^(settled|done|completed?|failed|cancell?ed|delivered|sent|ok|ended|finished|closed|expired|kept|dropped|missed|succeeded|success|error|skipped|retired|revoked|resolved|applied|dismissed|declined|denied|archived|outcome_unknown)$/;
/**
 * Pick from a column's allowed values, preferring a finished one for a state column.
 *
 * @param name - The column's name.
 * @param values - What the schema or a CHECK constraint allows.
 */
export function pickState<T>(name: string, values: readonly T[]): T {
  if (!/(^|_)(state|status)$/.test(name)) return pick(values);
  // Mostly it went well: a failed or limited row carries detail (marks, a stored limit) the seed can't invent.
  const good = values.filter((v) => typeof v === 'string' && SUCCEEDED.test(v));
  const done = values.filter((v) => typeof v === 'string' && FINISHED.test(v));
  return pick(good.length && rand() < 0.995 ? good : done.length ? done : values);
}
const SUCCEEDED =
  /^(settled|done|completed?|delivered|sent|ok|ended|finished|closed|kept|succeeded|success|applied|resolved)$/;

/**
 * A value for one column of one row: sometimes NULL where allowed, else what its CHECK rule, its
 * enum or its type and name call for.
 *
 * @param c - The column.
 * @param rule - What the table's CHECK constraints say about it, if anything.
 */
export function valueFor(c: ColumnInfo, rule: ColumnRule | undefined): unknown {
  if (!c.notNull) {
    if (NULL_MODEL.test(c.name))
      return rand() < 0.25 ? null : pick(['qa-model-a', 'qa-model-b', 'qa-model-c']);
    if (rand() < 0.3) return null;
  }
  if (rule?.inList?.length) return pickState(c.name, rule.inList);
  if (rule?.json) return rule.json === 'array' ? '[]' : '{}';
  if (c.enumValues) return pickState(c.name, c.enumValues);
  const v = plainValue(c);
  return rule?.maxLength && typeof v === 'string' ? v.slice(0, rule.maxLength) : v;
}

/**
 * A non-NULL value from the column's type and name alone: times, ids, hashes, paths, JSON, text.
 *
 * @param c - The column.
 */
export function plainValue(c: ColumnInfo): unknown {
  if (c.dataType === 'boolean' || c.mode === 'boolean') return rand() < 0.5 ? 1 : 0;
  if (c.mode === 'timestamp') return Math.floor(when() / 1000);
  if (c.mode === 'timestamp_ms') return when();
  if (c.dataType === 'json' || c.mode === 'json') return isListName(c.name) ? '[]' : '{}';
  if (c.sqlType.includes('INT')) {
    if (isTimeName(c.name)) return when();
    if (/count|tokens|bytes|size|seq|version|generation|attempt/.test(c.name)) return int(0, 5000);
    return int(0, 1);
  }
  if (c.sqlType.includes('REAL') || c.sqlType.includes('NUM'))
    return Math.round(rand() * 10_000) / 100;
  if (c.sqlType.includes('BLOB')) return Buffer.from(letters(16));
  // TEXT
  if (isTimeName(c.name)) return new Date(when()).toISOString();
  if (c.name === 'id' || /_id$/.test(c.name) || c.name === 'ulid') return ulid();
  if (/hash|digest|sha/.test(c.name))
    return Array.from({ length: 64 }, () => pick([...'0123456789abcdef'])).join('');
  if (/(path|cwd|dir|folder)$/.test(c.name)) return `/qa-home/${letters(6)}/${letters(8)}`;
  if (/(url|link|href)$/.test(c.name)) return `https://qa.example.test/${letters(10)}`;
  if (isListName(c.name)) return '[]';
  if (isJsonName(c.name)) return '{}';
  if (/(text|content|summary|description|prompt|message|reason|error|note|title)$/.test(c.name))
    return `qa- ${words(3, 40)}`;
  return `qa-${letters(int(4, 16))}`;
}
