/**
 * Five-field cron, read the way GitHub Actions and DorkOS schedules read it
 * (UTC; minute hour day-of-month month day-of-week), only as far as
 * `alarm-health` needs: when does a schedule next fire after a given instant.
 *
 * Supports `*`, numbers, `a-b`, `/n` steps, `,` lists and three-letter month
 * and day names. When both day fields are restricted a day matching either
 * fires, as in Vixie cron.
 */

/** A parsed cron expression. */
export interface Cron {
  minutes: number[];
  hours: number[];
  dom: Set<number>;
  months: Set<number>;
  dow: Set<number>;
  domStar: boolean;
  dowStar: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_MS = 86_400_000;

function value(s: string, names: string[] | undefined, offset: number): number | null {
  const named = names?.indexOf(s.toLowerCase()) ?? -1;
  if (named >= 0) return named + offset;
  return /^\d+$/.test(s) ? Number(s) : null;
}

function field(
  text: string,
  min: number,
  max: number,
  names?: string[],
  offset = 0
): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) return null;
    let lo: number | null;
    let hi: number | null;
    if (m[1] === '*') [lo, hi] = [min, max];
    else if (m[1]!.includes('-')) {
      const [a, b] = m[1]!.split('-');
      [lo, hi] = [value(a ?? '', names, offset), value(b ?? '', names, offset)];
    } else {
      lo = value(m[1]!, names, offset);
      hi = m[2] === undefined ? lo : max;
    }
    if (lo === null || hi === null || lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Parse a five-field cron expression.
 *
 * @param expr - e.g. `30 12 * * 1-5`.
 * @returns The parsed schedule, or `null` when it is not one this reader understands.
 */
export function parseCron(expr: string): Cron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [mi, h, dom, mo, dow] = parts as [string, string, string, string, string];
  const minutes = field(mi, 0, 59);
  const hours = field(h, 0, 23);
  const days = field(dom, 1, 31);
  const months = field(mo, 1, 12, MONTHS, 1);
  const weekdays = field(dow, 0, 7, DAYS);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  return {
    minutes,
    hours,
    dom: new Set(days),
    months: new Set(months),
    dow: new Set(weekdays.map((d) => d % 7)),
    domStar: dom.startsWith('*'),
    dowStar: dow.startsWith('*'),
  };
}

function dayMatches(c: Cron, day: Date): boolean {
  if (!c.months.has(day.getUTCMonth() + 1)) return false;
  const byDom = c.dom.has(day.getUTCDate());
  const byDow = c.dow.has(day.getUTCDay());
  if (c.domStar && c.dowStar) return true;
  if (c.domStar) return byDow;
  if (c.dowStar) return byDom;
  return byDom || byDow;
}

/**
 * The first time any of `crons` fires strictly after `after`.
 *
 * @param crons - One or more parsed schedules (a workflow can carry several).
 * @param after - The instant to search from.
 * @returns The fire time, or `null` when none fires within about thirteen months.
 */
export function nextFire(crons: readonly Cron[], after: Date): Date | null {
  const t0 = after.getTime();
  let best: number | null = null;
  for (const c of crons) {
    const start = Math.floor(t0 / DAY_MS) * DAY_MS;
    search: for (let d = 0; d <= 400; d++) {
      const day = start + d * DAY_MS;
      if (best !== null && day > best) break;
      if (!dayMatches(c, new Date(day))) continue;
      for (const h of c.hours)
        for (const m of c.minutes) {
          const t = day + h * 3_600_000 + m * 60_000;
          if (t > t0) {
            if (best === null || t < best) best = t;
            break search;
          }
        }
    }
  }
  return best === null ? null : new Date(best);
}
