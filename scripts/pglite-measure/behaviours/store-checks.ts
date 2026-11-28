/** The store checks of behaviour 5, also run after the hard-stop extra. */
import type { Pool } from 'pg';

/** What the checks found. Empty `problems` means the store is consistent. */
export interface StoreCheck {
  entries: number;
  channels: number;
  problems: string[];
}

/**
 * Every channel's numbers run 1 to its last_seq with no gap; no entry has a negative number; the
 * next value of each sequence is above every value in use.
 */
export async function checkStore(pool: Pool): Promise<StoreCheck> {
  const problems: string[] = [];
  const gaps = await pool.query<{ id: string; last_seq: string; n: string; max: string | null }>(
    `SELECT c.id, c.last_seq::text, count(e.id)::text AS n, max(e.seq)::text AS max
     FROM channels c LEFT JOIN entries e ON e.channel_id=c.id AND e.seq>0
     GROUP BY c.id, c.last_seq`
  );
  for (const row of gaps.rows) {
    const max = Number(row.max ?? 0);
    if (Number(row.n) !== Number(row.last_seq) || max !== Number(row.last_seq))
      problems.push(`channel ${row.id}: ${row.n} entries, max ${max}, last_seq ${row.last_seq}`);
  }
  const negative = await pool.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM entries WHERE seq<=0'
  );
  if (negative.rows[0].n !== '0') problems.push(`${negative.rows[0].n} entries without a number`);
  // Sequences owned by a column: the next value is above the largest in use.
  const owned = await pool.query<{ seq: string; tbl: string; col: string }>(
    `SELECT s.oid::regclass::text AS seq, t.oid::regclass::text AS tbl, a.attname AS col
     FROM pg_class s
     JOIN pg_depend d ON d.objid=s.oid AND d.classid='pg_class'::regclass AND d.deptype IN ('a','i')
     JOIN pg_class t ON t.oid=d.refobjid
     JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid
     WHERE s.relkind='S'`
  );
  for (const row of owned.rows) {
    const max = await pool.query<{ max: string | null }>(
      `SELECT max(${row.col})::text AS max FROM ${row.tbl}`
    );
    const last = await pool.query<{ last_value: string; is_called: boolean }>(
      `SELECT last_value::text, is_called FROM ${row.seq}`
    );
    const next = Number(last.rows[0].last_value) + (last.rows[0].is_called ? 1 : 0);
    if (max.rows[0].max !== null && next <= Number(max.rows[0].max))
      problems.push(`${row.seq}: next ${next} not above ${max.rows[0].max}`);
  }
  // The unnumbered sequence: every insert took one value, so it is at least the entry count.
  const entries = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM entries');
  const unnumbered = await pool.query<{ last_value: string }>(
    'SELECT last_value::text FROM entries_unnumbered_seq'
  );
  if (Number(unnumbered.rows[0].last_value) < Number(entries.rows[0].n))
    problems.push(
      `entries_unnumbered_seq at ${unnumbered.rows[0].last_value}, below ${entries.rows[0].n} entries`
    );
  return { entries: Number(entries.rows[0].n), channels: gaps.rows.length, problems };
}
